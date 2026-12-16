/**
 * Speech vendor pool, mirroring the LLM layer's registry
 * (`tools/llm/registry.ts`) and open-skydive's config defaults
 * (`config.py`, MIT): a vendor = endpoint + key env + model env.
 *
 * `SPEECH_PROVIDER` accepts a spec — `vendor` or `vendor:model`
 * ("openai:gpt-4o-mini-transcribe", "groq:whisper-large-v3-turbo",
 * "openai-compatible:large-v3"). The model may itself contain slashes
 * (gateway model ids), so a spec splits on the first colon only. A bare
 * vendor ("openai", the historical SpeakingOS spelling) resolves the model
 * from the vendor's env var, then its default.
 */

export interface SpeechProviderDef {
  name: string;
  /** Base URL including any version prefix ("https://api.openai.com/v1"). Empty for openai-compatible until SPEECH_BASE_URL is set. */
  baseUrl: string;
  /** Env var holding this vendor's API key. SPEECH_API_KEY always wins. */
  keyEnv?: string;
  /** Whether an API key is required (local servers: false). Default true. */
  keyRequired?: boolean;
  /** Env var that may override the model when the spec carries none. */
  modelEnv?: string;
  defaultModel?: string;
}

export const BUILTIN_SPEECH_PROVIDERS: SpeechProviderDef[] = [
  {
    name: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    keyEnv: 'OPENAI_API_KEY',
    modelEnv: 'OPENAI_TRANSCRIPTION_MODEL',
    defaultModel: 'gpt-4o-transcribe',
  },
  {
    name: 'groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyEnv: 'GROQ_API_KEY',
    modelEnv: 'GROQ_TRANSCRIPTION_MODEL',
    defaultModel: 'whisper-large-v3-turbo',
  },
  {
    name: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    keyEnv: 'GEMINI_API_KEY',
    modelEnv: 'GEMINI_TRANSCRIPTION_MODEL',
    defaultModel: 'gemini-2.5-flash',
  },
  { name: 'deepseek', baseUrl: 'https://api.deepseek.com', keyEnv: 'DEEPSEEK_API_KEY' },
  {
    name: 'openai-compatible',
    baseUrl: '',
    keyEnv: 'SPEECH_API_KEY',
    keyRequired: false,
    modelEnv: 'SPEECH_MODEL',
  },
  {
    name: 'whisper-local',
    baseUrl: 'http://127.0.0.1:8080/v1',
    keyRequired: false,
    modelEnv: 'WHISPER_LOCAL_MODEL',
    defaultModel: 'whisper-1',
  },
];

/** Every vendor `createSpeechTool` accepts, plus the fake. */
export const SPEECH_VENDOR_NAMES: string[] = [
  'fake',
  ...BUILTIN_SPEECH_PROVIDERS.map((p) => p.name),
];

/** "openrouter:google/gemini-2.5-flash" -> ["openrouter", "google/gemini-2.5-flash"] (open-skydive's split_spec). */
export function splitSpeechSpec(spec: string): [vendor: string, model: string] {
  const trimmed = spec.trim();
  const colon = trimmed.indexOf(':');
  if (colon === -1) return [trimmed.toLowerCase(), ''];
  return [trimmed.slice(0, colon).trim().toLowerCase(), trimmed.slice(colon + 1).trim()];
}

export function resolveSpeechProvider(name: string): SpeechProviderDef {
  const def = BUILTIN_SPEECH_PROVIDERS.find((p) => p.name === name);
  if (!def) {
    throw new Error(
      `Unknown SPEECH_PROVIDER "${name}". Available: ${SPEECH_VENDOR_NAMES.join(', ')} ` +
        '(use vendor:model, e.g. "groq:whisper-large-v3-turbo").',
    );
  }
  return def;
}

/** SPEECH_API_KEY (generic) wins over the vendor's own env var, like LLM_API_KEY. */
export function speechProviderKey(def: SpeechProviderDef): string | undefined {
  return process.env.SPEECH_API_KEY || (def.keyEnv ? process.env[def.keyEnv] : undefined);
}

export function speechProviderModel(def: SpeechProviderDef, override?: string): string {
  const model =
    override || (def.modelEnv ? process.env[def.modelEnv] : undefined) || def.defaultModel || '';
  if (!model && def.name !== 'deepseek') {
    throw new Error(
      `No speech model configured for provider "${def.name}" — pass one in the spec ` +
        `(SPEECH_PROVIDER=${def.name}:<model>) or set ${def.modelEnv ?? 'SPEECH_MODEL'}.`,
    );
  }
  return model;
}

/** Effective base URL: per-vendor env override (WHISPER_LOCAL_BASE_URL, …), then SPEECH_BASE_URL for the generic vendor, then the preset. */
export function speechProviderBaseUrl(def: SpeechProviderDef): string {
  const vendorEnv = process.env[`${def.name.toUpperCase().replace(/-/g, '_')}_BASE_URL`];
  const base =
    vendorEnv ||
    (def.name === 'openai-compatible' ? process.env.SPEECH_BASE_URL : undefined) ||
    def.baseUrl;
  const stripped = base.replace(/\/+$/, '');
  if (!stripped) {
    throw new Error(
      'SPEECH_PROVIDER=openai-compatible requires SPEECH_BASE_URL (e.g. http://127.0.0.1:8000/v1 for a local Whisper server, or your gateway URL)',
    );
  }
  return stripped;
}
