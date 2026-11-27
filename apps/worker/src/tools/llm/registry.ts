import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { WireProtocol } from './types.js';

/**
 * A provider = endpoint + wire protocol + credential/model env wiring.
 * Magpie-style pool: built-ins below, plus any custom entry from
 * providers.json (see providers.example.json at the repo root).
 */
export interface ProviderDef {
  name: string;
  baseUrl: string;
  /** Wire protocol; defaults to 'openai-chat'. Overridable via LLM_PROTOCOL. */
  protocol?: WireProtocol;
  /** Env var holding this provider's API key; LLM_API_KEY always takes precedence. */
  keyEnv?: string;
  /** Whether an API key is required (local gateways / Ollama: false). Default true. */
  keyRequired?: boolean;
  /** Env var that may override the model. */
  modelEnv?: string;
  defaultModel?: string;
}

export const BUILTIN_PROVIDERS: ProviderDef[] = [
  { name: 'openai', baseUrl: 'https://api.openai.com/v1', keyEnv: 'OPENAI_API_KEY', modelEnv: 'OPENAI_ASSESSMENT_MODEL', defaultModel: 'gpt-4.1-mini' },
  { name: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', keyEnv: 'DEEPSEEK_API_KEY', modelEnv: 'DEEPSEEK_MODEL', defaultModel: 'deepseek-chat' },
  { name: 'moonshot', baseUrl: 'https://api.moonshot.cn/v1', keyEnv: 'MOONSHOT_API_KEY', modelEnv: 'MOONSHOT_MODEL', defaultModel: 'moonshot-v1-32k' },
  { name: 'zhipu', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', keyEnv: 'ZHIPU_API_KEY', modelEnv: 'ZHIPU_MODEL', defaultModel: 'glm-4-plus' },
  { name: 'qwen', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keyEnv: 'QWEN_API_KEY', modelEnv: 'QWEN_MODEL', defaultModel: 'qwen-plus' },
  { name: 'minimax', baseUrl: 'https://api.minimaxi.com/v1', keyEnv: 'MINIMAX_API_KEY', modelEnv: 'MINIMAX_MODEL', defaultModel: 'MiniMax-M1' },
  { name: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY', modelEnv: 'OPENROUTER_MODEL', defaultModel: 'openai/gpt-4o-mini' },
  { name: 'ollama', baseUrl: 'http://localhost:11434/v1', keyEnv: '', keyRequired: false, modelEnv: 'OLLAMA_MODEL', defaultModel: 'llama3.1:8b' },
  { name: 'anthropic', baseUrl: 'https://api.anthropic.com', protocol: 'anthropic', keyEnv: 'ANTHROPIC_API_KEY', modelEnv: 'ANTHROPIC_MODEL', defaultModel: 'claude-sonnet-4-20250514' },
  { name: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', protocol: 'gemini', keyEnv: 'GEMINI_API_KEY', modelEnv: 'GEMINI_MODEL', defaultModel: 'gemini-2.5-flash' },
];

/**
 * Custom provider pool (magpie mechanism #2): any OpenAI-compatible or
 * self-hosted gateway, declared in providers.json at the repo root, or at
 * SPEAKINGOS_PROVIDERS_FILE. Keys stay in env vars, never in the file.
 *
 * Loaded lazily and cached; a malformed repo-root providers.json degrades
 * to "no custom providers" with a warning (never crashes the worker), while
 * an explicitly configured SPEAKINGOS_PROVIDERS_FILE still fails fast.
 */
let customProvidersCache: ProviderDef[] | null = null;

/** Test helper: force the provider pool to re-read on next load. */
export function clearProviderCache(): void {
  customProvidersCache = null;
}

export function loadCustomProviders(): ProviderDef[] {
  if (customProvidersCache) return customProvidersCache;
  const explicit = process.env.SPEAKINGOS_PROVIDERS_FILE;
  const candidates = explicit ? [explicit] : [defaultProvidersFile()];
  const merged: ProviderDef[] = [];
  for (const file of candidates) {
    if (!existsSync(file)) {
      if (explicit) throw new Error(`SPEAKINGOS_PROVIDERS_FILE does not exist: ${file}`);
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      if (explicit) throw new Error(`SPEAKINGOS_PROVIDERS_FILE is not valid JSON (${file}): ${String(error)}`);
      console.warn(`[llm] ignoring malformed providers file ${file}: ${String(error)}`);
      continue;
    }
    const providers: Array<Record<string, unknown>> = Array.isArray((raw as { providers?: unknown[] }).providers)
      ? ((raw as { providers: Array<Record<string, unknown>> }).providers)
      : [];
    for (const entry of providers) {
      if (typeof entry?.name !== 'string' || typeof entry.baseUrl !== 'string') {
        throw new Error(`Invalid provider entry in ${file}: each provider needs at least "name" and "baseUrl"`);
      }
      merged.push({ keyRequired: true, ...entry } as ProviderDef);
    }
  }
  customProvidersCache = merged;
  return merged;
}

function defaultProvidersFile(): string {
  try {
    return fileURLToPath(new URL('../../../../../providers.json', import.meta.url));
  } catch {
    return 'providers.json';
  }
}

export function resolveProvider(name: string): ProviderDef {
  const builtin = BUILTIN_PROVIDERS.find((provider) => provider.name === name);
  if (builtin) return builtin;
  const custom = loadCustomProviders().find((provider) => provider.name === name);
  if (custom) return custom;
  const names = new Set<string>([...BUILTIN_PROVIDERS.map((provider) => provider.name), ...loadCustomProviders().map((provider) => provider.name)]);
  names.add('openai-compatible');
  throw new Error(`Unknown LLM_PROVIDER "${name}". Available: ${[...names].join(', ')}. Custom gateways: add an entry to providers.json (see providers.example.json).`);
}

export function providerKey(def: ProviderDef): string | undefined {
  return process.env.LLM_API_KEY || (def.keyEnv ? process.env[def.keyEnv] : undefined);
}

export function providerModel(def: ProviderDef, override?: string): string {
  const model = override || (def.modelEnv ? process.env[def.modelEnv] : undefined) || def.defaultModel;
  if (!model) {
    throw new Error(`No model configured for provider "${def.name}" — set ${def.modelEnv ?? 'a model override'} (or pass one explicitly, e.g. via llm:probe).`);
  }
  return model;
}

export function requireKey(def: ProviderDef): void {
  if (def.keyRequired !== false && !providerKey(def)) {
    throw new Error(`Missing API key for provider "${def.name}": set ${def.keyEnv ?? 'LLM_API_KEY'}`);
  }
}
