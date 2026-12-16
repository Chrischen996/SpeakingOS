/**
 * Provider-agnostic speech-to-text, mirroring the LLM layer's contract
 * (`tools/llm/types.ts`): business code (the `stt` worker) only ever depends
 * on {@link SpeechTool}, never on a concrete vendor. Adapted from
 * open-skydive's `audio/stt.py` `STT` protocol (MIT, Open Skydive
 * contributors), widened from raw PCM to "download the stored recording,
 * then transcribe it" because SpeakingOS recordings arrive as browser
 * MediaRecorder blobs in object storage.
 */
import { cleanTranscript } from '@speakingos/shared';

export interface TranscribeInput {
  /** Object-storage key of the recording (see tools/s3-audio.tool.ts). */
  storageKey: string;
  mimeType: string;
  /**
   * ISO language code ("en", "pt-BR") or "auto" to let the service detect.
   * Normalized per provider; omit to use the provider's configured default.
   */
  language?: string;
  /**
   * Recording length when known (the session's media asset carries it).
   * Duration-capped vendors (DeepSeek ASR: 120 s) refuse over-long audio
   * before anything is uploaded; the fake provider grows its canned text
   * with length, like a real recognizer.
   */
  durationMs?: number;
}

export interface SpeechResult {
  /** Cleaned transcript: noise tags removed, whitespace collapsed. */
  text: string;
  confidence: number | null;
  /** Vendor name ("openai", "groq", "gemini", "deepseek", "whisper-local", "fake", …). */
  provider: string;
  /** Wall-clock latency of the transcription request, when measured. */
  latencyMs?: number;
}

export interface SpeechTool {
  readonly provider: string;
  readonly model: string;
  transcribe(input: TranscribeInput): Promise<SpeechResult>;
}

/** Downloads a stored recording by key. Injectable for tests. */
export type AudioDownloader = (storageKey: string) => Promise<Buffer>;

/** The configured speech vendor has no API key. Raised before any audio moves. */
export class MissingSpeechKeyError extends Error {
  readonly vendorLabel: string;
  constructor(vendor: string, model: string, keyEnv?: string) {
    super(`no API key for speech-to-text ${vendor}:${model}${keyEnv ? ` — set ${keyEnv}` : ''}`);
    this.name = 'MissingSpeechKeyError';
    this.vendorLabel = vendor;
  }
}

/** The speech service takes shorter audio than this. Nothing was sent. */
export class AudioTooLongError extends Error {
  readonly vendorLabel: string;
  readonly seconds: number;
  readonly limitS: number;
  constructor(vendorLabel: string, seconds: number, limitS: number) {
    super(
      `${vendorLabel} speech-to-text takes at most ${limitS} s at a time; ` +
        `this was ${Math.ceil(seconds)} s, so nothing was sent`,
    );
    this.name = 'AudioTooLongError';
    this.vendorLabel = vendorLabel;
    this.seconds = seconds;
    this.limitS = limitS;
  }
}

/**
 * Speech was sent but nothing recognizable came back — silence, coughs, or a
 * recording the service heard as noise tags only. Kept distinct from a
 * transport failure so the session error can ask for a re-record instead of
 * blaming the network.
 */
export class NoSpeechError extends Error {
  constructor(provider: string) {
    super(
      `No speech was detected in the recording (${provider} returned no words). ` +
        'Ask the user to record again closer to the microphone.',
    );
    this.name = 'NoSpeechError';
  }
}

/**
 * The one exit every adapter's raw text passes through: strip non-speech
 * tags ("[BLANK_AUDIO]", "(coughing)", "♪") and refuse an empty result
 * instead of handing the assessment step a phantom transcript.
 */
export function finishTranscript(provider: string, rawText: string): string {
  const text = cleanTranscript(rawText);
  if (!text) throw new NoSpeechError(provider);
  return text;
}
