export type WireProtocol = 'openai-chat' | 'openai-responses' | 'anthropic' | 'gemini';

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string };

export type JsonSchema = Record<string, unknown>;

export interface ChatOptions {
  temperature?: number;
  maxTokens?: number;
}

export interface LlmModelInfo {
  id: string;
  name?: string;
}

/** Token accounting reported by the provider, normalized to OpenAI-style names. */
export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface LlmChatResult {
  text: string;
  usage?: TokenUsage;
}

/**
 * Provider-agnostic LLM client. Business code only ever depends on this
 * interface, never on a concrete vendor SDK. Every wire protocol
 * (OpenAI Chat, OpenAI Responses, Anthropic Messages, Gemini) is
 * normalized into this shape, magpie-style.
 */
export interface LlmClient {
  readonly provider: string;
  readonly model: string;
  readonly protocol: WireProtocol;
  /** Token usage of the last completed request, when the provider reports it (feeds llm_usage_logs). */
  readonly lastUsage?: TokenUsage;
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<LlmChatResult>;
  /** Chat and require a JSON object matching `schema` (schema-validated by the model when supported). */
  chatJson<T>(messages: ChatMessage[], schema: JsonSchema, name?: string): Promise<T>;
  /** Model catalog of the endpoint (magpie's "model discovery"; vendors without a catalog throw a helpful error). */
  listModels(): Promise<LlmModelInfo[]>;
}
