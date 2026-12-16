/**
 * Speech provider pool — the STT counterpart of the LLM layer
 * (`tools/llm/index.ts`), following open-skydive's `make_stt(spec)`
 * (audio/stt.py, MIT):
 *
 *   SPEECH_PROVIDER=openai:gpt-4o-mini-transcribe | groq:whisper-large-v3-turbo
 *   SPEECH_PROVIDER=gemini:gemini-2.5-flash       | deepseek:asr
 *   SPEECH_PROVIDER=whisper-local[:model]         | openai-compatible:<model>
 *   SPEECH_PROVIDER=fake[:<text>]                 | openai   (legacy bare vendor)
 *
 * Configuration fails fast at startup (missing key, unresolvable model,
 * non-loopback local URL, bad language) — same contract as
 * `createLlmClient`. Unset SPEECH_PROVIDER means the fake, so UI-only
 * development needs no keys.
 */
import { DeepSeekTranscription } from './deepseek.js';
import { FakeSpeechTool } from './fake.js';
import { GeminiTranscription } from './gemini.js';
import { normalizeLanguage } from './language.js';
import { OpenAiCompatibleTranscription } from './openai-compatible.js';
import {
  resolveSpeechProvider,
  speechProviderBaseUrl,
  speechProviderKey,
  speechProviderModel,
  splitSpeechSpec,
  SPEECH_VENDOR_NAMES,
} from './registry.js';
import { type SpeechTool } from './types.js';
import {
  LocalWhisperTranscription,
  LOCAL_WHISPER_VENDOR,
  probeLocalWhisper,
} from './whisper-local.js';
import { speechFetch, stripSlash } from './http.js';

export * from './types.js';
export * from './language.js';
export { OpenAiCompatibleTranscription } from './openai-compatible.js';
export { GeminiTranscription } from './gemini.js';
export { DeepSeekTranscription, DEEPSEEK_ASR_MAX_SECONDS } from './deepseek.js';
export { FakeSpeechTool, DEFAULT_FAKE_TEXT } from './fake.js';
export {
  LocalWhisperTranscription,
  LocalSpeechUrlError,
  loopbackUrl,
  probeLocalWhisper,
} from './whisper-local.js';
export {
  BUILTIN_SPEECH_PROVIDERS,
  resolveSpeechProvider,
  speechProviderBaseUrl,
  speechProviderKey,
  speechProviderModel,
  splitSpeechSpec,
  SPEECH_VENDOR_NAMES,
  type SpeechProviderDef,
} from './registry.js';

/** All specs `createSpeechTool` accepts (for help/probe output). */
export function supportedSpeechProviders(): string[] {
  return [...SPEECH_VENDOR_NAMES];
}

/**
 * Build a speech tool from a spec string or, by default, the
 * SPEECH_PROVIDER env var ("fake" when unset). `fake:<text>` returns the
 * text after the colon as the canned transcript (open-skydive's FakeSTT).
 */
export function createSpeechTool(spec: string = process.env.SPEECH_PROVIDER ?? 'fake'): SpeechTool {
  const [vendor, specModel] = splitSpeechSpec(spec);
  const language = normalizeLanguage(process.env.SPEECH_LANGUAGE ?? 'en');

  if (vendor === 'fake') {
    return new FakeSpeechTool(specModel || undefined);
  }

  const def = resolveSpeechProvider(vendor);
  const baseUrl = speechProviderBaseUrl(def);
  const model = speechProviderModel(def, specModel || undefined);
  const apiKey = speechProviderKey(def);
  const keyEnv = def.keyEnv;

  switch (vendor) {
    case 'openai':
    case 'groq':
    case 'openai-compatible':
      return new OpenAiCompatibleTranscription({
        vendor,
        model,
        baseUrl,
        apiKey,
        keyEnv,
        language,
      });
    case LOCAL_WHISPER_VENDOR:
      return new LocalWhisperTranscription({ model, baseUrl, language });
    case 'gemini':
      return new GeminiTranscription({ model, baseUrl, apiKey, keyEnv, language });
    case 'deepseek':
      return new DeepSeekTranscription({ baseUrl, apiKey, keyEnv });
    default:
      // resolveSpeechProvider above already throws for unknown vendors.
      throw new Error(
        `Unknown SPEECH_PROVIDER "${vendor}". Available: ${SPEECH_VENDOR_NAMES.join(', ')}`,
      );
  }
}

export interface SpeechProbeReport {
  provider: string;
  model: string;
  language: string;
  baseUrl: string | null;
  keyPresent: boolean;
  keyRequired: boolean;
  ok: boolean;
  detail: string;
}

/**
 * Connectivity/config probe, the speech counterpart of `probeLlm`:
 *
 *   npm run speech:probe -w @speakingos/worker -- groq:whisper-large-v3-turbo
 *
 * Sends no audio, ever. whisper-local gets a real loopback GET (it is on
 * this machine); the OpenAI-compatible family gets a `/models` catalog
 * GET when reachable; gemini/deepseek have no cheap unauthenticated ping,
 * so they report configuration validity only.
 */
export async function probeSpeech(
  spec: string = process.env.SPEECH_PROVIDER ?? 'fake',
): Promise<SpeechProbeReport> {
  const [vendor, specModel] = splitSpeechSpec(spec);
  const language = normalizeLanguage(process.env.SPEECH_LANGUAGE ?? 'en');

  if (vendor === 'fake') {
    return {
      provider: 'fake',
      model: '',
      language,
      baseUrl: null,
      keyPresent: false,
      keyRequired: false,
      ok: true,
      detail: 'fake provider returns canned text; nothing to probe',
    };
  }

  const def = resolveSpeechProvider(vendor);
  const baseUrl = speechProviderBaseUrl(def);
  const model = speechProviderModel(def, specModel || undefined);
  const key = speechProviderKey(def);
  const keyRequired = def.keyRequired !== false;
  const report: SpeechProbeReport = {
    provider: vendor,
    model,
    language,
    baseUrl,
    keyPresent: Boolean(key),
    keyRequired,
    ok: false,
    detail: '',
  };
  if (keyRequired && !key) {
    report.detail = `no API key: set ${def.keyEnv ?? 'SPEECH_API_KEY'}`;
    return report;
  }

  // Building the tool re-validates everything (loopback URL, language, …).
  try {
    createSpeechTool(spec);
  } catch (error) {
    return { ...report, detail: error instanceof Error ? error.message : String(error) };
  }

  if (vendor === LOCAL_WHISPER_VENDOR) {
    const detail = await probeLocalWhisper(baseUrl);
    return { ...report, ok: detail.startsWith('answers'), detail };
  }
  if (vendor === 'openai' || vendor === 'groq' || vendor === 'openai-compatible') {
    try {
      const response = await speechFetch(
        `${stripSlash(baseUrl)}/models`,
        {
          headers: key ? { Authorization: `Bearer ${key}` } : {},
        },
        `${vendor}/probe`,
      );
      if (!response.ok) {
        return { ...report, detail: `endpoint answered HTTP ${response.status} on GET /models` };
      }
      const data = (await response.json()) as { data?: Array<{ id?: string }> };
      const count = data.data?.length ?? 0;
      return {
        ...report,
        ok: true,
        detail: `answers at ${baseUrl} (${count} model${count === 1 ? '' : 's'} listed; no audio sent)`,
      };
    } catch (error) {
      return { ...report, detail: error instanceof Error ? error.message : String(error) };
    }
  }
  return {
    ...report,
    ok: true,
    detail: `configuration valid for ${baseUrl}; no cheap ping exists for this vendor, so no audio was sent — record a real answer to test transcription`,
  };
}
