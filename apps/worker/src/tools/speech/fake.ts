/**
 * Canned transcription for UI-only development and tests — the default
 * when SPEECH_PROVIDER is unset. Ported from open-skydive's `FakeSTT`
 * (audio/stt.py, MIT): partials there grow with audio length like a real
 * recognizer; here the returned text grows with the known duration when
 * one is supplied. Never touches storage or the network.
 */
import {
  finishTranscript,
  type SpeechResult,
  type SpeechTool,
  type TranscribeInput,
} from './types.js';

export const DEFAULT_FAKE_TEXT =
  'Yes, I enjoy drinking coffee because it helps me focus in the morning.';

export class FakeSpeechTool implements SpeechTool {
  readonly provider = 'fake';
  readonly model = '';
  calls = 0;

  constructor(private readonly text: string = DEFAULT_FAKE_TEXT) {}

  async transcribe(input: TranscribeInput): Promise<SpeechResult> {
    this.calls += 1;
    const words = this.text.split(/\s+/).filter(Boolean);
    let text = this.text;
    if (input.durationMs !== undefined && words.length > 0) {
      const seconds = input.durationMs / 1000;
      const n = Math.max(1, Math.min(words.length, Math.floor(seconds * 3)));
      text = words.slice(0, n).join(' ');
    }
    return {
      text: finishTranscript(this.provider, text),
      confidence: 0.92,
      provider: this.provider,
    };
  }
}
