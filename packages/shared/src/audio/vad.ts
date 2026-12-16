/**
 * Energy VAD with adaptive noise floor and hangover. Pure TypeScript on
 * mono PCM16 samples (Int16Array) — no DOM, no Node APIs — so the web
 * recorder and the worker share one implementation.
 *
 * Adapted from open-skydive's `audio/vad.py` (MIT, Open Skydive
 * contributors). One deliberate adaptation: "speech" events only carry a
 * copy of the utterance-so-far when `emitSpeechPcm` is on (the Python
 * pipeline transcribes partials from it; the web recorder only needs the
 * start/end edges, and copying a growing 90 s buffer per chunk is wasteful).
 */

export interface VadOptions {
  /** Sample rate of the fed PCM16, Hz. */
  rate?: number;
  /** dB above the adaptive noise floor required for "voiced". */
  marginDb?: number;
  /** Absolute floor (dBFS) for speech, however quiet the room is. */
  minDb?: number;
  /** Sustained voiced audio needed to open an utterance, ms. */
  startMs?: number;
  /** Sustained silence needed to close an utterance, ms. */
  hangoverMs?: number;
  /** Force-close an utterance this long, seconds. */
  maxUtteranceS?: number;
  /** Materialize utterance PCM on "speech" events (see header). Default true. */
  emitSpeechPcm?: boolean;
}

export type VadEventKind = 'start' | 'speech' | 'end';

export interface VadEvent {
  kind: VadEventKind;
  /** Whole utterance so far ("speech") or final utterance ("end"). Empty on "start". */
  pcm: Int16Array;
  /** Seconds since the first chunk was fed. */
  t: number;
}

const EMPTY = new Int16Array(0);

/** RMS level of PCM16 samples in dBFS (full scale = 32768). Silence → -120. */
export function rmsDbfs(samples: Int16Array): number {
  if (samples.length === 0) return -120;
  let acc = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i]!;
    acc += s * s;
  }
  const mean = acc / samples.length;
  if (mean <= 0) return -120;
  return 20 * Math.log10(Math.sqrt(mean) / 32768);
}

function concat(chunks: Int16Array[]): Int16Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Int16Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export class EnergyVad {
  readonly rate: number;
  readonly marginDb: number;
  readonly minDb: number;
  readonly startMs: number;
  readonly hangoverMs: number;
  readonly maxUtteranceS: number;
  readonly emitSpeechPcm: boolean;

  /** Adaptive noise floor in dBFS; exposed for meters/debugging. */
  noiseDb = -60;
  private voicedSamples = 0;
  private silentSamples = 0;
  private active = false;
  private buf: Int16Array[] = [];
  private bufSamples = 0;
  private pre: Int16Array[] = [];
  private totalSamples = 0;

  constructor(options: VadOptions = {}) {
    this.rate = options.rate ?? 16000;
    this.marginDb = options.marginDb ?? 12;
    this.minDb = options.minDb ?? -45;
    this.startMs = options.startMs ?? 90;
    this.hangoverMs = options.hangoverMs ?? 500;
    this.maxUtteranceS = options.maxUtteranceS ?? 20;
    this.emitSpeechPcm = options.emitSpeechPcm ?? true;
  }

  get isActive(): boolean {
    return this.active;
  }

  private get t(): number {
    return this.totalSamples / this.rate;
  }

  feed(chunk: Int16Array): VadEvent[] {
    // Count PCM16 samples so fractional milliseconds survive across chunks,
    // exactly like the Python original counts samples, not chunks.
    this.totalSamples += chunk.length;
    const db = rmsDbfs(chunk);
    const voiced = db > Math.max(this.minDb, this.noiseDb + this.marginDb);
    if (!voiced && !this.active) {
      this.noiseDb = 0.95 * this.noiseDb + 0.05 * db;
    }

    const out: VadEvent[] = [];
    if (!this.active) {
      // Pre-roll: keep the last ~10 chunks so the utterance opens with the
      // attack of the first word instead of mid-syllable.
      this.pre = [...this.pre.slice(-9), chunk];
      this.voicedSamples = voiced ? this.voicedSamples + chunk.length : 0;
      if (this.voicedSamples * 1000 >= this.startMs * this.rate) {
        this.active = true;
        this.silentSamples = 0;
        this.buf = [...this.pre];
        this.bufSamples = this.buf.reduce((sum, part) => sum + part.length, 0);
        out.push({ kind: 'start', pcm: EMPTY, t: this.t });
      }
      return out;
    }

    this.buf.push(chunk);
    this.bufSamples += chunk.length;
    this.silentSamples = voiced ? 0 : this.silentSamples + chunk.length;
    out.push({ kind: 'speech', pcm: this.emitSpeechPcm ? concat(this.buf) : EMPTY, t: this.t });
    if (
      this.silentSamples * 1000 >= this.hangoverMs * this.rate ||
      this.bufSamples / this.rate >= this.maxUtteranceS
    ) {
      out.push({ kind: 'end', pcm: concat(this.buf), t: this.t });
      this.active = false;
      this.voicedSamples = 0;
      this.buf = [];
      this.bufSamples = 0;
      this.pre = [];
    }
    return out;
  }

  /** Close an in-flight utterance, if any (stream ended mid-speech). */
  flush(): VadEvent[] {
    if (this.active && this.bufSamples > 0) {
      this.active = false;
      const pcm = concat(this.buf);
      this.buf = [];
      this.bufSamples = 0;
      return [{ kind: 'end', pcm, t: this.t }];
    }
    return [];
  }
}
