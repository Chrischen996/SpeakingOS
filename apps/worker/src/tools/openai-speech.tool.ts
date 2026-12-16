/**
 * Backwards-compatible shim. The speech layer now lives in
 * `tools/speech/` (multi-vendor, spec-driven — see speech/index.ts);
 * `OpenAiSpeechTool` keeps its original no-arg, env-driven contract
 * (SPEECH_PROVIDER=openai semantics: OPENAI_API_KEY +
 * OPENAI_TRANSCRIPTION_MODEL) for any existing importers.
 */
import { createSpeechTool } from './speech/index.js';
import type { SpeechResult, SpeechTool, TranscribeInput } from './speech/index.js';

export * from './speech/types.js';
export { OpenAiCompatibleTranscription } from './speech/openai-compatible.js';

/** @deprecated Prefer `createSpeechTool('openai')` from `./speech/index.js`. */
export class OpenAiSpeechTool implements SpeechTool {
  private readonly inner: SpeechTool;

  constructor() {
    this.inner = createSpeechTool('openai');
  }

  get provider(): string {
    return this.inner.provider;
  }

  get model(): string {
    return this.inner.model;
  }

  transcribe(input: TranscribeInput): Promise<SpeechResult> {
    return this.inner.transcribe(input);
  }
}
