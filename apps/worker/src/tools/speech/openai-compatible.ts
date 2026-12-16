/**
 * OpenAI-compatible transcription wire protocol:
 *   POST {baseUrl}/audio/transcriptions  (multipart: model, file, response_format, language?)
 *
 * Covers OpenAI (`openai:`), Groq (`groq:`), local/self-hosted servers
 * (`openai-compatible:`, key optional — LiteLLM, vLLM, faster-whisper-server
 * often run keyless), and — via the loopback-hardened subclass in
 * whisper-local.ts — a Whisper server on this machine.
 *
 * Ported from open-skydive's `OpenAITranscription` (audio/stt.py, MIT):
 * same form fields, same "refuse before sending anything when the key is
 * missing" rule, same short safe error text. The audio arrives as the
 * stored recording blob rather than PCM16, so no WAV repackaging happens.
 */
import { downloadAudio as s3DownloadAudio } from '../s3-audio.tool.js';
import { audioFilename, httpError, speechFetch, stripSlash } from './http.js';
import { normalizeLanguage } from './language.js';
import {
  finishTranscript,
  MissingSpeechKeyError,
  type AudioDownloader,
  type SpeechResult,
  type SpeechTool,
  type TranscribeInput,
} from './types.js';

export interface OpenAiCompatibleOptions {
  vendor?: string;
  model: string;
  baseUrl: string;
  apiKey?: string | null;
  /** Key env var name, for the missing-key message. */
  keyEnv?: string;
  /** Configured default language (already normalized or raw; normalized here). */
  language?: string;
  downloadAudio?: AudioDownloader;
  /** Refuse redirects instead of following them (loopback-only servers). */
  refuseRedirects?: boolean;
}

export class OpenAiCompatibleTranscription implements SpeechTool {
  readonly provider: string;
  readonly model: string;
  protected readonly baseUrl: string;
  protected readonly apiKey: string | null;
  protected readonly keyEnv?: string;
  protected readonly defaultLanguage: string;
  protected readonly download: AudioDownloader;
  protected readonly refuseRedirects: boolean;

  constructor(options: OpenAiCompatibleOptions) {
    this.provider = options.vendor ?? 'openai';
    this.model = options.model;
    this.baseUrl = stripSlash(options.baseUrl);
    this.apiKey = options.apiKey ?? null;
    this.keyEnv = options.keyEnv;
    this.defaultLanguage = normalizeLanguage(
      options.language ?? process.env.SPEECH_LANGUAGE ?? 'en',
    );
    this.download = options.downloadAudio ?? s3DownloadAudio;
    this.refuseRedirects = options.refuseRedirects ?? false;
  }

  /** Vendor display name for errors ("openai:gpt-4o-transcribe"). */
  get name(): string {
    return `${this.provider}:${this.model}`;
  }

  /** Multipart form fields (no file): model + format + language when set. */
  form(language: string): Record<string, string> {
    const data: Record<string, string> = { model: this.model, response_format: 'json' };
    if (language) data.language = language;
    return data;
  }

  protected effectiveLanguage(input: TranscribeInput): string {
    return input.language !== undefined ? normalizeLanguage(input.language) : this.defaultLanguage;
  }

  async transcribe(input: TranscribeInput): Promise<SpeechResult> {
    if (
      !this.apiKey &&
      this.provider !== 'openai-compatible' &&
      this.provider !== 'whisper-local'
    ) {
      throw new MissingSpeechKeyError(this.provider, this.model, this.keyEnv);
    }
    const audio = await this.download(input.storageKey);
    const started = Date.now();
    const response = await this.postTranscription(audio, input);
    const latencyMs = Date.now() - started;
    if (this.refuseRedirects && response.status >= 300 && response.status < 400) {
      throw new Error(
        `local speech-to-text answered with a redirect (HTTP ${response.status}); refused`,
      );
    }
    if (!response.ok) throw httpError(response.status, await response.text());
    const data = (await response.json()) as { text?: unknown };
    const raw = typeof data.text === 'string' ? data.text : '';
    return {
      text: finishTranscript(this.provider, raw),
      confidence: null,
      provider: this.provider,
      latencyMs,
    };
  }

  protected async postTranscription(audio: Buffer, input: TranscribeInput): Promise<Response> {
    const form = new FormData();
    for (const [key, value] of Object.entries(this.form(this.effectiveLanguage(input))))
      form.set(key, value);
    const mime = input.mimeType || 'audio/webm';
    form.set('file', new Blob([new Uint8Array(audio)], { type: mime }), audioFilename(mime));
    return speechFetch(
      `${this.baseUrl}/audio/transcriptions`,
      {
        method: 'POST',
        headers: this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {},
        body: form,
        ...(this.refuseRedirects ? { redirect: 'manual' as const } : {}),
      },
      `${this.provider}/transcribe`,
    );
  }
}
