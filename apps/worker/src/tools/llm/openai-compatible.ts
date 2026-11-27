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

/** Parse an LLM reply as JSON, tolerating stray prose around the object. */
export function parseJsonReply<T>(content: string): T {
  try {
    return JSON.parse(content) as T;
  } catch {
    const start = content.indexOf('{');
    const end = content.lastIndexOf('}');
    if (start === -1 || end <= start) throw new Error('LLM reply contained no JSON object');
    return JSON.parse(content.slice(start, end + 1)) as T;
  }
}

export const stripSlash = (url: string): string => url.replace(/\/+$/, '');

export function splitSystem(messages: ChatMessage[]): { system: string; rest: ChatMessage[] } {
  const system = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n');
  return { system, rest: messages.filter((message) => message.role !== 'system') };
}

const DEFAULT_LLM_TIMEOUT_MS = 120_000;

/** Per-request LLM timeout in ms, shared by every protocol adapter (override: LLM_TIMEOUT_MS). */
export function llmTimeoutMs(): number {
  const raw = process.env.LLM_TIMEOUT_MS;
  const value = raw ? Number(raw) : DEFAULT_LLM_TIMEOUT_MS;
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_LLM_TIMEOUT_MS;
}

/**
 * fetch with a hard timeout: a hung upstream endpoint must never wedge a
 * BullMQ worker job. All protocol adapters route through this helper.
 */
export function llmFetch(input: string, init?: RequestInit, label = 'llm'): Promise<Response> {
  const timeoutMs = llmTimeoutMs();
  return fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) }).catch((error: unknown) => {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new Error(`LLM request timed out after ${timeoutMs} ms (${label}); set LLM_TIMEOUT_MS to adjust`);
    }
    throw error;
  });
}

function baseHeaders(def: ProviderDef): Record<string, string> {
  const key = providerKey(def);
  return key ? { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` } : { 'Content-Type': 'application/json' };
}

async function listOpenAiModels(def: ProviderDef, label: string): Promise<LlmModelInfo[]> {
  const response = await llmFetch(`${stripSlash(def.baseUrl)}/models`, { headers: baseHeaders(def) }, `${label}/${def.name}/list-models`);
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 200);
    throw new Error(`Model listing failed (${label}/${def.name}): HTTP ${response.status} ${detail}`);
  }
  const data = (await response.json()) as { data?: Array<{ id?: string; name?: string }> };
  const list: LlmModelInfo[] = [];
  for (const model of data.data ?? []) {
    if (typeof model.id !== 'string' || model.id === '') continue;
    list.push(model.name ? { id: model.id, name: model.name } : { id: model.id });
  }
  return list;
}

/**
 * Magpie mechanism #1 — protocol adapters.
 *
 * OpenAI Chat Completions wire protocol. Covers OpenAI, DeepSeek, Moonshot,
 * Zhipu, Qwen, MiniMax, OpenRouter, Ollama, and any self-hosted or
 * magpie-gateway endpoint that speaks it.
 */
export class OpenAiChatClient implements LlmClient {
  readonly protocol: WireProtocol = 'openai-chat';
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
    return this.completions({
      messages,
      ...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
      ...(options?.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
    });
  }

  async chatJson<T>(messages: ChatMessage[], schema: JsonSchema, name = 'result'): Promise<T> {
    const system: ChatMessage = {
      role: 'system',
      content:
        `You must respond with a single valid JSON object named "${name}" that exactly matches the required schema. ` +
        'Do not include prose, markdown or code fences.',
    };
    try {
      const { text } = await this.completions({
        messages: [system, ...messages],
        response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } },
      });
      return parseJsonReply<T>(text);
    } catch (error) {
      // Providers without structured-output support fall back to plain JSON mode.
      if (!(error instanceof Error) || !/response_format|json_schema|structured|unsupported/i.test(error.message)) throw error;
      const { text } = await this.completions({
        messages: [system, ...messages],
        response_format: { type: 'json_object' },
      });
      return parseJsonReply<T>(text);
    }
  }

  async listModels(): Promise<LlmModelInfo[]> {
    return listOpenAiModels(this.def, 'openai-chat');
  }

  private async completions(body: Record<string, unknown>): Promise<LlmChatResult> {
    const response = await llmFetch(
      `${stripSlash(this.def.baseUrl)}/chat/completions`,
      {
        method: 'POST',
        headers: baseHeaders(this.def),
        body: JSON.stringify({ model: this.model, ...body }),
      },
      `openai-chat/${this.provider}/${this.model}`,
    );
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error(`LLM request failed (${this.provider}/${this.model}): HTTP ${response.status} ${detail}`);
    }
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error(`LLM response from ${this.provider} had no message content`);
    const usage: TokenUsage | undefined = data.usage
      ? {
          promptTokens: data.usage.prompt_tokens,
          completionTokens: data.usage.completion_tokens,
          totalTokens: data.usage.total_tokens,
        }
      : undefined;
    this._lastUsage = usage;
    return { text: content, usage };
  }
}

/** OpenAI Responses API wire protocol (used by newer OpenAI endpoints and the magpie gateway). */
export class OpenAiResponsesClient implements LlmClient {
  readonly protocol: WireProtocol = 'openai-responses';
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
    const { system, rest } = splitSystem(messages);
    return this.responses({
      ...(system ? { instructions: system } : {}),
      input: rest,
      ...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
      ...(options?.maxTokens !== undefined ? { max_output_tokens: options.maxTokens } : {}),
    });
  }

  async chatJson<T>(messages: ChatMessage[], schema: JsonSchema, name = 'result'): Promise<T> {
    const { system, rest } = splitSystem(messages);
    const { text } = await this.responses({
      instructions: [
        system,
        `Respond with a single valid JSON object named "${name}" that matches the schema. No prose, markdown or code fences.`,
      ]
        .filter(Boolean)
        .join('\n'),
      input: rest,
      text: { format: { type: 'json_schema', name, strict: true, schema } },
    });
    return parseJsonReply<T>(text);
  }

  async listModels(): Promise<LlmModelInfo[]> {
    return listOpenAiModels(this.def, 'openai-responses');
  }

  private async responses(body: Record<string, unknown>): Promise<LlmChatResult> {
    const response = await llmFetch(
      `${stripSlash(this.def.baseUrl)}/responses`,
      {
        method: 'POST',
        headers: baseHeaders(this.def),
        body: JSON.stringify({ model: this.model, ...body }),
      },
      `openai-responses/${this.model}`,
    );
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error(`LLM request failed (openai-responses/${this.model}): HTTP ${response.status} ${detail}`);
    }
    const data = (await response.json()) as {
      output_text?: string;
      output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
      usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
    };
    let content = data.output_text;
    if (typeof content !== 'string' || content.length === 0) {
      content = (data.output ?? [])
        .flatMap((item) => item.content ?? [])
        .filter((part) => part.type === 'output_text' && typeof part.text === 'string')
        .map((part) => part.text as string)
        .join('');
    }
    if (!content) throw new Error('OpenAI Responses API reply had no output text');
    const usage: TokenUsage | undefined = data.usage
      ? {
          promptTokens: data.usage.input_tokens,
          completionTokens: data.usage.output_tokens,
          totalTokens: data.usage.total_tokens,
        }
      : undefined;
    this._lastUsage = usage;
    return { text: content, usage };
  }
}
