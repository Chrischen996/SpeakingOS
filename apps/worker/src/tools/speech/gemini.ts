/**
 * Google Gemini transcription: `generateContent` with the recording inline
 * (base64), asked to transcribe verbatim. Ported from open-skydive's
 * `GeminiTranscription` (audio/stt.py, MIT) with two adaptations for
 * SpeakingOS:
 *
 *   - the output cap is 4096 tokens, not 256: open-skydive transcribes
 *     one-line computer commands, an IELTS answer is up to ~90 s of speech;
 *   - the recording goes inline as its stored blob with its real MIME
 *     type (Gemini accepts WAV/MP3/AIFF/AAC/OGG/FLAC inline; a browser
 *     WebM recording may need a WAV-capable provider instead).
 *
 * Gemini has no language field, so the language is named in the prompt.
 */
import { downloadAudio as s3DownloadAudio } from '../s3-audio.tool.js';
import { httpError, speechFetch, stripSlash } from './http.js';
import { languageName, normalizeLanguage } from './language.js';
import {
  finishTranscript,
  MissingSpeechKeyError,
  type AudioDownloader,
  type SpeechResult,
  type SpeechTool,
  type TranscribeInput,
} from './types.js';

const BASE_PROMPT =
  'Transcribe this audio verbatim. Return only the spoken words, or an empty string if there is no speech.';

export interface GeminiTranscriptionOptions {
  model: string;
  baseUrl: string;
  apiKey?: string | null;
  keyEnv?: string;
  language?: string;
  downloadAudio?: AudioDownloader;
  maxOutputTokens?: number;
}

export class GeminiTranscription implements SpeechTool {
  readonly provider = 'gemini';
  readonly model: string;
  private readonly baseUrl: string;
  private readonly apiKey: string | null;
  private readonly keyEnv?: string;
  private readonly defaultLanguage: string;
  private readonly download: AudioDownloader;
  readonly maxOutputTokens: number;

  constructor(options: GeminiTranscriptionOptions) {
    this.model = (options.model || 'gemini-2.5-flash').replace(/^models\//, '');
    this.baseUrl = stripSlash(options.baseUrl);
    this.apiKey = options.apiKey ?? null;
    this.keyEnv = options.keyEnv;
    this.defaultLanguage = normalizeLanguage(
      options.language ?? process.env.SPEECH_LANGUAGE ?? 'en',
    );
    this.download = options.downloadAudio ?? s3DownloadAudio;
    this.maxOutputTokens = options.maxOutputTokens ?? 4096;
  }

  get name(): string {
    return `gemini:${this.model}`;
  }

  prompt(language: string): string {
    if (!language) return BASE_PROMPT;
    return `The speaker uses ${languageName(language)}. ${BASE_PROMPT}`;
  }

  async transcribe(input: TranscribeInput): Promise<SpeechResult> {
    if (!this.apiKey) throw new MissingSpeechKeyError(this.provider, this.model, this.keyEnv);
    const language =
      input.language !== undefined ? normalizeLanguage(input.language) : this.defaultLanguage;
    const audio = await this.download(input.storageKey);
    const mimeType = (input.mimeType || 'audio/wav').split(';')[0]!.trim().toLowerCase();
    const payload = {
      contents: [
        {
          role: 'user',
          parts: [
            { inline_data: { mime_type: mimeType, data: audio.toString('base64') } },
            { text: this.prompt(language) },
          ],
        },
      ],
      generationConfig: { temperature: 0, maxOutputTokens: this.maxOutputTokens },
    };
    const started = Date.now();
    const response = await speechFetch(
      `${this.baseUrl}/models/${this.model}:generateContent`,
      {
        method: 'POST',
        headers: { 'x-goog-api-key': this.apiKey, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      },
      'gemini/transcribe',
    );
    const latencyMs = Date.now() - started;
    if (!response.ok) throw httpError(response.status, await response.text());
    const data = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
    };
    const raw = (data.candidates ?? [])
      .flatMap((candidate) => candidate.content?.parts ?? [])
      .filter((part) => part.text && !part.thought)
      .map((part) => part.text!)
      .join('');
    return {
      text: finishTranscript(this.provider, raw),
      confidence: null,
      provider: this.provider,
      latencyMs,
    };
  }
}
