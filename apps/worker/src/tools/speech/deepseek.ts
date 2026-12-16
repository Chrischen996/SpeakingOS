/**
 * DeepSeek ASR: `POST {baseUrl}/v1/tools/asr`, one model, no model field,
 * language detected by the service. Ported from open-skydive's
 * `DeepSeekTranscription` (audio/stt.py, MIT) — including the discipline
 * that matters for SpeakingOS: the 120 s per-request cap is checked
 * against the known recording duration *before* the audio is downloaded
 * or uploaded, so an over-long answer fails instantly instead of after a
 * round trip. (The web recorder caps at 90 s, so this only bites API
 * clients that upload longer audio.)
 */
import { downloadAudio as s3DownloadAudio } from '../s3-audio.tool.js';
import { audioFilename, httpError, speechFetch, stripSlash } from './http.js';
import {
  AudioTooLongError,
  finishTranscript,
  MissingSpeechKeyError,
  type AudioDownloader,
  type SpeechResult,
  type SpeechTool,
  type TranscribeInput,
} from './types.js';

export const DEEPSEEK_ASR_MAX_SECONDS = 120;

export interface DeepSeekTranscriptionOptions {
  baseUrl: string;
  apiKey?: string | null;
  keyEnv?: string;
  downloadAudio?: AudioDownloader;
}

export class DeepSeekTranscription implements SpeechTool {
  readonly provider = 'deepseek';
  readonly model = 'asr';
  private readonly baseUrl: string;
  private readonly apiKey: string | null;
  private readonly keyEnv?: string;
  private readonly download: AudioDownloader;

  constructor(options: DeepSeekTranscriptionOptions) {
    this.baseUrl = stripSlash(options.baseUrl);
    this.apiKey = options.apiKey ?? null;
    this.keyEnv = options.keyEnv;
    this.download = options.downloadAudio ?? s3DownloadAudio;
  }

  get name(): string {
    return 'deepseek:asr';
  }

  async transcribe(input: TranscribeInput): Promise<SpeechResult> {
    if (!this.apiKey) throw new MissingSpeechKeyError(this.provider, this.model, this.keyEnv);
    if (input.durationMs !== undefined && input.durationMs > DEEPSEEK_ASR_MAX_SECONDS * 1000) {
      throw new AudioTooLongError('DeepSeek', input.durationMs / 1000, DEEPSEEK_ASR_MAX_SECONDS);
    }
    const audio = await this.download(input.storageKey);
    const mime = input.mimeType || 'audio/webm';
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(audio)], { type: mime }), audioFilename(mime));
    const started = Date.now();
    const response = await speechFetch(
      `${this.baseUrl}/v1/tools/asr`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}` },
        body: form,
      },
      'deepseek/transcribe',
    );
    const latencyMs = Date.now() - started;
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
}
