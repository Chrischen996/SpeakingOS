import { AnthropicClient } from './anthropic.js';
import { OpenAiChatClient, OpenAiResponsesClient } from './openai-compatible.js';
import { GeminiClient } from './gemini.js';
import { BUILTIN_PROVIDERS, loadCustomProviders, resolveProvider, type ProviderDef } from './registry.js';
import type { LlmClient, LlmModelInfo, WireProtocol } from './types.js';

export * from './types.js';
export { BUILTIN_PROVIDERS, loadCustomProviders, resolveProvider } from './registry.js';
export { OpenAiChatClient, OpenAiResponsesClient, parseJsonReply, llmFetch, llmTimeoutMs } from './openai-compatible.js';
export { AnthropicClient } from './anthropic.js';
export { GeminiClient } from './gemini.js';

/** Magpie mechanism #1: one pool, all wire protocols (openai-chat / openai-responses / anthropic / gemini). */
function clientFor(def: ProviderDef, modelOverride?: string): LlmClient {
  const protocol: WireProtocol = (process.env.LLM_PROTOCOL as WireProtocol | undefined) ?? def.protocol ?? 'openai-chat';
  switch (protocol) {
    case 'anthropic':
      return new AnthropicClient(def, modelOverride);
    case 'gemini':
      return new GeminiClient(def, modelOverride);
    case 'openai-responses':
      return new OpenAiResponsesClient(def, modelOverride);
    case 'openai-chat':
      return new OpenAiChatClient(def, modelOverride);
    default:
      throw new Error(`Unsupported LLM_PROTOCOL "${protocol}". Supported: openai-chat, openai-responses, anthropic, gemini.`);
  }
}

/** All provider names that createLlmClient accepts right now (built-ins + pool + openai-compatible). */
export function supportedLlmProviders(): string[] {
  return [...BUILTIN_PROVIDERS.map((provider) => provider.name), 'openai-compatible', ...loadCustomProviders().map((provider) => provider.name)];
}

/**
 * Build an LLM client from environment configuration.
 *
 *   LLM_PROVIDER=openai-compatible — any custom OpenAI-compatible endpoint
 *       LLM_BASE_URL / LLM_API_KEY (optional) / LLM_MODEL / LLM_PROTOCOL
 *
 *   LLM_PROVIDER=<name> — built-in vendor, or a custom provider declared in
 *       providers.json (magpie mechanism #2: your own gateways, keys stay in env)
 *
 *   LLM_PROTOCOL=<wire> — force a specific wire protocol on any provider
 *   LLM_TIMEOUT_MS — hard timeout for every LLM request (default 120000)
 */
export function createLlmClient(provider = process.env.LLM_PROVIDER ?? 'fake', modelOverride?: string): LlmClient {
  if (provider === 'fake') throw new Error('LLM_PROVIDER=fake has no LLM client; use FakeAssessmentAgent instead');
  let def: ProviderDef;
  if (provider === 'openai-compatible') {
    const baseUrl = process.env.LLM_BASE_URL;
    if (!baseUrl) {
      throw new Error(`LLM_PROVIDER=openai-compatible requires LLM_BASE_URL (e.g. http://127.0.0.1:3425/v1 for a magpie gateway)`);
    }
    def = { name: 'openai-compatible', baseUrl, modelEnv: 'LLM_MODEL', keyEnv: 'LLM_API_KEY', keyRequired: false };
  } else {
    def = resolveProvider(provider);
  }
  return clientFor({ keyRequired: true, ...def }, modelOverride);
}

/**
 * Magpie mechanism #3: model discovery + connectivity test for a provider.
 *
 *   npm run llm:probe -w @speakingos/worker [-- <provider> [<model>]]
 *
 * Returns the model catalog (when the endpoint exposes one) plus a live
 * ping result for the target model.
 */
export interface LlmProbeReport {
  provider: string;
  protocol: string;
  model: string;
  pingOk: boolean;
  pingMs: number;
  pingReply?: string;
  error?: string;
  models: LlmModelInfo[];
}

export async function probeLlm(provider = process.env.LLM_PROVIDER ?? 'fake', modelOverride?: string): Promise<LlmProbeReport> {
  const client = createLlmClient(provider, modelOverride);
  const report: LlmProbeReport = {
    provider: client.provider,
    protocol: client.protocol,
    model: client.model,
    pingOk: false,
    pingMs: 0,
    models: [],
  };
  try {
    report.models = await client.listModels();
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
  }
  const start = Date.now();
  try {
    const { text } = await client.chat([{ role: 'user', content: 'Reply with exactly one word: OK' }], { maxTokens: 16 });
    report.pingOk = true;
    report.pingMs = Date.now() - start;
    report.pingReply = text.slice(0, 200);
  } catch (error) {
    report.pingMs = Date.now() - start;
    report.error = [report.error, error instanceof Error ? error.message : String(error)].filter(Boolean).join(' | ');
  }
  return report;
}
