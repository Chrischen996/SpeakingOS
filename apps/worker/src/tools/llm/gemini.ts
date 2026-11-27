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

/**
 * Google Gemini generateContent wire protocol (magpie mechanism #1, protocol adapter).
 * baseUrl is the API root, e.g. https://generativelanguage.googleapis.com
 * (a trailing /v1beta is tolerated and stripped).
 */
export class GeminiClient implements LlmClient {
  readonly protocol: WireProtocol = 'gemini';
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
    return this.generateContent(messages, options, false);
  }

  async chatJson<T>(messages: ChatMessage[], _schema: JsonSchema, name = 'result'): Promise<T> {
    const { system, rest } = splitSystem(messages);
    const { text } = await this.generateContent(
      [
        {
          role: 'system',
          content:
            `Respond with a single valid JSON object named "${name}" that matches the schema. No prose, markdown or code fences. ` +
            (system ? `\n${system}` : ''),
        },
        ...rest,
      ],
      undefined,
      true,
    );
    return parseJsonReply<T>(text);
  }

  async listModels(): Promise<LlmModelInfo[]> {
    const response = await llmFetch(
      `${this.baseUrl()}/v1beta/models?pageSize=100`,
      { headers: this.headers() },
      `gemini/${this.def.name}/list-models`,
    );
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 200);
      throw new Error(`Model listing failed (gemini/${this.def.name}): HTTP ${response.status} ${detail}`);
    }
    const data = (await response.json()) as { models?: Array<{ name?: string; displayName?: string }> };
    const list: LlmModelInfo[] = [];
    for (const model of data.models ?? []) {
      const id = (model.name ?? '').replace(/^models\//, '');
      if (id === '') continue;
      list.push(model.displayName ? { id, name: model.displayName } : { id });
    }
    return list;
  }

  private baseUrl(): string {
    const raw = stripSlash(this.def.baseUrl);
    return raw.endsWith('/v1beta') ? raw.slice(0, -'/v1beta'.length) : raw;
  }

  private headers(): Record<string, string> {
    const key = providerKey(this.def);
    return key ? { 'x-goog-api-key': key } : {};
  }

  private async generateContent(messages: ChatMessage[], options: ChatOptions | undefined, jsonMode: boolean): Promise<LlmChatResult> {
    const { system, rest } = splitSystem(messages);
    const contents = rest.map((message) => ({ role: message.role === 'assistant' ? 'model' : 'user', parts: [{ text: message.content }] }));
    const generationConfig: Record<string, unknown> = {};
    if (options?.temperature !== undefined) generationConfig.temperature = options.temperature;
    if (options?.maxTokens !== undefined) generationConfig.maxOutputTokens = options.maxTokens;
    if (jsonMode) generationConfig.responseMimeType = 'application/json';

    const body: Record<string, unknown> = { contents };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (Object.keys(generationConfig).length) body.generationConfig = generationConfig;

    const response = await llmFetch(
      `${this.baseUrl()}/v1beta/models/${encodeURIComponent(this.model)}:generateContent`,
      { method: 'POST', headers: { ...this.headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      `gemini/${this.model}`,
    );
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error(`LLM request failed (gemini/${this.model}): HTTP ${response.status} ${detail}`);
    }
    const data = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
    };
    const text = (data.candidates?.[0]?.content?.parts ?? []).map((part) => part.text ?? '').join('');
    if (!text) throw new Error('Gemini response contained no text (possibly blocked by safety filters)');
    const usage: TokenUsage | undefined = data.usageMetadata
      ? {
          promptTokens: data.usageMetadata.promptTokenCount,
          completionTokens: data.usageMetadata.candidatesTokenCount,
          totalTokens: data.usageMetadata.totalTokenCount,
        }
      : undefined;
    this._lastUsage = usage;
    return { text, usage };
  }
}
