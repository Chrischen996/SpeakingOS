import { llmFetch, parseJsonReply, splitSystem, stripSlash } from './openai-compatible.js';
import { providerKey, providerModel, requireKey, type ProviderDef } from './registry.js';
import type {
  ChatMessage,
  ChatOptions,
  JsonSchema,
  LlmChatResult,
  LlmClient,
  LlmModelInfo,
  TokenUsage,
  WireProtocol,
} from './types.js';

/** Native Anthropic Messages API (magpie mechanism #1, protocol adapter). */
export class AnthropicClient implements LlmClient {
  readonly protocol: WireProtocol = 'anthropic';
  private _lastUsage: TokenUsage | undefined;

  constructor(private readonly def: ProviderDef, private readonly modelOverride?: string) {
    requireKey(def);
  }

  get lastUsage(): TokenUsage | undefined {
    return this._lastUsage;
  }

  get provider(): string {
    return this.def.name;
  }

  get model(): string {
    return providerModel(this.def, this.modelOverride);
  }

  async chat(messages: ChatMessage[], options?: ChatOptions): Promise<LlmChatResult> {
    return this.messages({
      max_tokens: options?.maxTokens ?? 4096,
      ...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
      ...this.shape(messages),
    });
  }

  async chatJson<T>(messages: ChatMessage[], schema: JsonSchema, name = 'result'): Promise<T> {
    const { system, rest } = splitSystem(messages);
    const { text } = await this.messages({
      max_tokens: 8192,
      ...this.shape([
        {
          role: 'system',
          content:
            `Respond with a single valid JSON object named "${name}" that matches the schema. No prose, markdown or code fences. ` +
            (system ? `\n${system}` : ''),
        },
        ...rest,
      ]),
    });
    return parseJsonReply<T>(text);
  }

  async listModels(): Promise<LlmModelInfo[]> {
    const response = await llmFetch(`${stripSlash(this.def.baseUrl)}/v1/models`, { headers: this.headers() }, `anthropic/${this.def.name}/list-models`);
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 200);
      throw new Error(`Model listing failed (anthropic/${this.def.name}): HTTP ${response.status} ${detail}`);
    }
    const data = (await response.json()) as { data?: Array<{ id?: string; display_name?: string }> };
    const list: LlmModelInfo[] = [];
    for (const model of data.data ?? []) {
      if (typeof model.id !== 'string' || model.id === '') continue;
      list.push(model.display_name ? { id: model.id, name: model.display_name } : { id: model.id });
    }
    return list;
  }

  private shape(messages: ChatMessage[]): { system?: string; messages: Array<{ role: string; content: string }> } {
    const { system, rest } = splitSystem(messages);
    return {
      ...(system ? { system } : {}),
      messages: rest.map((message) => ({ role: message.role, content: message.content })),
    };
  }

  private headers(): Record<string, string> {
    const key = providerKey(this.def);
    return key
      ? { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' }
      : { 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' };
  }

  private async messages(body: Record<string, unknown>): Promise<LlmChatResult> {
    const response = await llmFetch(
      `${stripSlash(this.def.baseUrl)}/v1/messages`,
      { method: 'POST', headers: this.headers(), body: JSON.stringify({ model: this.model, ...body }) },
      `anthropic/${this.model}`,
    );
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error(`LLM request failed (anthropic/${this.model}): HTTP ${response.status} ${detail}`);
    }
    const data = (await response.json()) as {
      content?: Array<{ type: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const text = (data.content ?? [])
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text as string)
      .join('');
    if (!text) throw new Error('Anthropic response contained no text');
    const usage: TokenUsage | undefined = data.usage
      ? {
          promptTokens: data.usage.input_tokens,
          completionTokens: data.usage.output_tokens,
          totalTokens: (data.usage.input_tokens ?? 0) + (data.usage.output_tokens ?? 0),
        }
      : undefined;
    this._lastUsage = usage;
    return { text, usage };
  }
}
