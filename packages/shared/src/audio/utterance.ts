/**
 * Utterance guards shared by the web recorder and the worker STT layer:
 *
 *   heardSpeech(pcm, rate)  false for (near-)silence: nothing is uploaded
 *                           or sent to a cloud speech service for a
 *                           recording without one loud-enough moment.
 *   cleanTranscript(text)   drops the non-speech tags speech-to-text writes
 *                           for noise ("[BLANK_AUDIO]", "(coughing)",
 *                           "[gunshot]", "♪ …") and returns "" when the
 *                           transcript holds nothing but tags.
 *
 * Adapted from open-skydive's `audio/utterance.py` (MIT, Open Skydive
 * contributors). The original's stop-word detection targets a computer-use
 * agent and is intentionally not ported: an IELTS answer that says "stop"
 * is content, not a command.
 */

import { rmsDbfs } from './vad.js';

/**
 * Quieter than this in every 30 ms window: digital or near silence. Far below
 * speech from any microphone (about -40 to -15 dBFS), so a quiet speaker
 * still gets through; a noisy room does too and is left to the transcript
 * check. This is the "do not upload at all" bar — deliberately lower (more
 * permissive) than the VAD's speech-start threshold.
 */
export const SILENCE_DBFS = -55;
const WINDOW_S = 0.03;

/** True when any 30 ms window of the PCM16 is louder than near-silence. */
export function heardSpeech(pcm: Int16Array, rate: number): boolean {
  const step = Math.max(1, Math.floor(rate * WINDOW_S));
  for (let i = 0; i < pcm.length; i += step) {
    if (rmsDbfs(pcm.subarray(i, i + step)) > SILENCE_DBFS) return true;
  }
  return false;
}

// [BLANK_AUDIO], [ Silence ], (coughs), (music), *laughs*, ♪ ... ♪
const TAGS = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫]+/g;
const HAS_WORD_CHARACTER = /[\p{L}\p{N}]/u;

/** The spoken words only; "" when the transcript holds nothing but noise tags. */
export function cleanTranscript(text: string | null | undefined): string {
  const words = (text ?? '').replace(TAGS, ' ');
  if (!HAS_WORD_CHARACTER.test(words)) return '';
  return words.split(/\s+/).filter(Boolean).join(' ');
}
