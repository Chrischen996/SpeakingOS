/**
 * The shared audio utilities (packages/shared/src/audio) — imported from
 * source here so this suite needs no prior build of @speakingos/shared.
 * Cases mirror open-skydive's test_voice_e2e utterance checks.
 */
import { describe, expect, it } from 'vitest';
import {
  cleanTranscript,
  heardSpeech,
} from '../../../../../../packages/shared/src/audio/utterance.js';
import { EnergyVad, rmsDbfs } from '../../../../../../packages/shared/src/audio/vad.js';

const RATE = 16000;
const CHUNK = 480; // 30 ms at 16 kHz

const loud = (value = 12000): Int16Array => new Int16Array(CHUNK).fill(value);
const silence = (): Int16Array => new Int16Array(CHUNK);

describe('rmsDbfs', () => {
  it('reports -120 for empty and digital-silence input', () => {
    expect(rmsDbfs(new Int16Array(0))).toBe(-120);
    expect(rmsDbfs(silence())).toBe(-120);
  });

  it('measures a constant signal against full scale', () => {
    expect(rmsDbfs(new Int16Array(100).fill(32767))).toBeCloseTo(0, 0);
    expect(rmsDbfs(new Int16Array(100).fill(16384))).toBeCloseTo(-6, 0);
  });
});

describe('EnergyVad', () => {
  it('opens only after sustained voiced audio (90 ms start)', () => {
    const vad = new EnergyVad({ rate: RATE });
    expect(vad.feed(loud())).toEqual([]);
    expect(vad.feed(loud())).toEqual([]);
    const events = vad.feed(loud());
    expect(events.map((e) => e.kind)).toEqual(['start']);
  });

  it('never opens on silence, however long', () => {
    const vad = new EnergyVad({ rate: RATE });
    for (let i = 0; i < 50; i += 1) expect(vad.feed(silence())).toEqual([]);
    expect(vad.isActive).toBe(false);
  });

  it('closes after the hangover of silence, with the utterance attached', () => {
    const vad = new EnergyVad({ rate: RATE, hangoverMs: 90 });
    vad.feed(loud());
    vad.feed(loud());
    vad.feed(loud()); // start (pre-roll included)
    expect(vad.feed(loud()).map((e) => e.kind)).toEqual(['speech']);
    vad.feed(silence());
    vad.feed(silence());
    const events = vad.feed(silence());
    expect(events.map((e) => e.kind)).toEqual(['speech', 'end']);
    const end = events[events.length - 1]!;
    expect(end.pcm.length).toBeGreaterThan(0);
    expect(vad.isActive).toBe(false);
  });

  it('flush() closes an in-flight utterance and is a no-op otherwise', () => {
    const vad = new EnergyVad({ rate: RATE });
    expect(vad.flush()).toEqual([]);
    vad.feed(loud());
    vad.feed(loud());
    vad.feed(loud());
    const flushed = vad.flush();
    expect(flushed.map((e) => e.kind)).toEqual(['end']);
    expect(flushed[0]!.pcm.length).toBeGreaterThan(0);
  });

  it('force-closes at maxUtteranceS even without silence', () => {
    const vad = new EnergyVad({ rate: RATE, maxUtteranceS: 0.09 });
    vad.feed(loud());
    vad.feed(loud());
    vad.feed(loud()); // opens; buffer already >= 90 ms with pre-roll
    const events = vad.feed(loud());
    expect(events.map((e) => e.kind)).toContain('end');
  });
});

describe('heardSpeech', () => {
  it('is false for silence and near-silence, true for speech-level audio', () => {
    expect(heardSpeech(new Int16Array(0), RATE)).toBe(false);
    expect(heardSpeech(silence(), RATE)).toBe(false);
    // ~-70 dBFS: below the -55 dBFS near-silence bar in every window.
    expect(heardSpeech(new Int16Array(16000).fill(10), RATE)).toBe(false);
    expect(heardSpeech(loud(), RATE)).toBe(true);
    expect(heardSpeech(new Int16Array(16000).fill(5000), RATE)).toBe(true);
  });
});

describe('cleanTranscript', () => {
  it('drops non-speech tags wholesale', () => {
    for (const text of [
      '[BLANK_AUDIO]',
      ' [ Silence ] ',
      '(coughing)',
      '[gunshot]',
      '*cough*',
      '♪ ♪',
      '...',
      '',
      null,
      undefined,
    ]) {
      expect(cleanTranscript(text as string), String(text)).toBe('');
    }
  });

  it('keeps the spoken words around the tags', () => {
    expect(cleanTranscript(' Open the notes. [BLANK_AUDIO]')).toBe('Open the notes.');
    expect(cleanTranscript('I (um) really (like) coffee')).toBe('I really coffee');
  });

  it('preserves non-Latin scripts', () => {
    expect(cleanTranscript('افتح الملاحظات')).toBe('افتح الملاحظات');
    expect(cleanTranscript('[BLANK_AUDIO] こんにちは')).toBe('こんにちは');
  });
});
