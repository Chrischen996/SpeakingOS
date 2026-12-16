//! Energy VAD with adaptive noise floor and hangover.
//!
//! Rust port of the shared TypeScript implementation
//! (`packages/shared/src/audio/vad.ts`), itself adapted from open-skydive's
//! `audio/vad.py` (MIT). Same defaults and semantics ("speech" PCM copies
//! are dropped — the recorder keeps its own capture buffer).
//!
//! Operates on mono PCM16 chunks at whatever rate the device produces;
//! timing thresholds are sample-count based, so they track wall time at
//! any rate.

#[derive(Clone, Copy, Debug)]
pub struct VadConfig {
    pub margin_db: f64,
    pub min_db: f64,
    pub start_ms: u64,
    pub hangover_ms: u64,
    pub max_utterance_s: f64,
}

impl Default for VadConfig {
    fn default() -> Self {
        VadConfig {
            margin_db: 12.0,
            min_db: -45.0,
            start_ms: 90,
            hangover_ms: 500,
            max_utterance_s: 20.0,
        }
    }
}

impl VadConfig {
    /// Desktop recorder tuning, same adaptation as the web/desktop-Electron
    /// recorders: IELTS speakers pause to think mid-answer.
    pub fn desktop_recorder() -> Self {
        VadConfig {
            hangover_ms: 3000,
            max_utterance_s: 90.0,
            ..VadConfig::default()
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum VadEvent {
    Start { t: f64 },
    End { t: f64 },
}

/// Quieter than this in every 30 ms window counts as near-silence: the
/// recording is never uploaded (same bar as the web recorder). Far below
/// speech from any microphone, so a quiet speaker still gets through.
pub const SILENCE_DBFS: f64 = -55.0;

/// Loudest 30 ms window RMS in the whole buffer (the upload guard's peak).
pub fn peak_dbfs(samples: &[i16], rate: u32) -> f64 {
    if samples.is_empty() {
        return -120.0;
    }
    let step = ((rate as f64 * 0.03) as usize).max(1);
    let mut peak = -120.0f64;
    for window in samples.chunks(step) {
        let db = rms_dbfs(window);
        if db > peak {
            peak = db;
        }
    }
    peak
}

/// RMS level of PCM16 samples in dBFS (full scale = 32768). Silence -> -120.
pub fn rms_dbfs(samples: &[i16]) -> f64 {
    if samples.is_empty() {
        return -120.0;
    }
    let mut acc: f64 = 0.0;
    for s in samples {
        let v = *s as f64;
        acc += v * v;
    }
    let mean = acc / samples.len() as f64;
    if mean <= 0.0 {
        return -120.0;
    }
    20.0 * (mean.sqrt() / 32768.0).log10()
}

pub struct EnergyVad {
    rate: u32,
    cfg: VadConfig,
    noise_db: f64,
    voiced_samples: u64,
    silent_samples: u64,
    active: bool,
    buffered_samples: u64,
    total_samples: u64,
}

impl EnergyVad {
    pub fn new(rate: u32, cfg: VadConfig) -> Self {
        EnergyVad {
            rate,
            cfg,
            noise_db: -60.0,
            voiced_samples: 0,
            silent_samples: 0,
            active: false,
            buffered_samples: 0,
            total_samples: 0,
        }
    }

    pub fn is_active(&self) -> bool {
        self.active
    }

    pub fn noise_db(&self) -> f64 {
        self.noise_db
    }

    fn t(&self) -> f64 {
        self.total_samples as f64 / self.rate as f64
    }

    pub fn feed(&mut self, chunk: &[i16]) -> Vec<VadEvent> {
        self.total_samples += chunk.len() as u64;
        let db = rms_dbfs(chunk);
        let voiced = db > self.cfg.min_db.max(self.noise_db + self.cfg.margin_db);
        if !voiced && !self.active {
            self.noise_db = 0.95 * self.noise_db + 0.05 * db;
        }

        let mut out = Vec::new();
        if !self.active {
            self.voiced_samples = if voiced {
                self.voiced_samples + chunk.len() as u64
            } else {
                0
            };
            if self.voiced_samples * 1000 >= self.cfg.start_ms * self.rate as u64 {
                self.active = true;
                self.silent_samples = 0;
                self.buffered_samples = self.voiced_samples;
                out.push(VadEvent::Start { t: self.t() });
            }
            return out;
        }

        self.buffered_samples += chunk.len() as u64;
        self.silent_samples = if voiced {
            0
        } else {
            self.silent_samples + chunk.len() as u64
        };
        let hangover_hit = self.silent_samples * 1000 >= self.cfg.hangover_ms * self.rate as u64;
        let max_hit = self.buffered_samples as f64 / self.rate as f64 >= self.cfg.max_utterance_s;
        if hangover_hit || max_hit {
            self.active = false;
            self.voiced_samples = 0;
            self.buffered_samples = 0;
            out.push(VadEvent::End { t: self.t() });
        }
        out
    }

    pub fn flush(&mut self) -> Vec<VadEvent> {
        if self.active && self.buffered_samples > 0 {
            self.active = false;
            self.buffered_samples = 0;
            return vec![VadEvent::End { t: self.t() }];
        }
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 16000;
    const CHUNK: usize = 480; // 30 ms at 16 kHz

    fn loud() -> Vec<i16> {
        vec![12000; CHUNK]
    }
    fn silence() -> Vec<i16> {
        vec![0; CHUNK]
    }

    #[test]
    fn peak_dbfs_finds_the_loudest_window() {
        assert_eq!(peak_dbfs(&[], RATE), -120.0);
        assert_eq!(peak_dbfs(&silence(), RATE), -120.0);
        let mut buf = silence();
        buf.extend(loud()); // one loud 30 ms window at the end
        buf.extend(silence());
        assert!(peak_dbfs(&buf, RATE) > -20.0);
        // ~-70 dBFS constant: below the -55 upload guard.
        let quiet = vec![10i16; 16000];
        assert!(peak_dbfs(&quiet, RATE) < SILENCE_DBFS);
    }

    #[test]
    fn rms_dbfs_of_silence_and_full_scale() {
        assert_eq!(rms_dbfs(&[]), -120.0);
        assert_eq!(rms_dbfs(&silence()), -120.0);
        assert!((rms_dbfs(&vec![32767; 100]) - 0.0).abs() < 0.1);
        assert!((rms_dbfs(&vec![16384; 100]) + 6.0).abs() < 0.1);
    }

    #[test]
    fn opens_only_after_sustained_voiced_audio() {
        let mut vad = EnergyVad::new(RATE, VadConfig::default());
        assert!(vad.feed(&loud()).is_empty());
        assert!(vad.feed(&loud()).is_empty());
        let events = vad.feed(&loud());
        assert!(matches!(events.first(), Some(VadEvent::Start { .. })));
    }

    #[test]
    fn never_opens_on_silence() {
        let mut vad = EnergyVad::new(RATE, VadConfig::default());
        for _ in 0..50 {
            assert!(vad.feed(&silence()).is_empty());
        }
        assert!(!vad.is_active());
    }

    #[test]
    fn closes_after_hangover() {
        let cfg = VadConfig {
            hangover_ms: 90,
            ..VadConfig::default()
        };
        let mut vad = EnergyVad::new(RATE, cfg);
        vad.feed(&loud());
        vad.feed(&loud());
        vad.feed(&loud());
        assert!(vad.is_active());
        vad.feed(&silence());
        vad.feed(&silence());
        let events = vad.feed(&silence());
        assert!(matches!(events.last(), Some(VadEvent::End { .. })));
        assert!(!vad.is_active());
    }

    #[test]
    fn flush_closes_in_flight_utterance() {
        let mut vad = EnergyVad::new(RATE, VadConfig::default());
        assert!(vad.flush().is_empty());
        vad.feed(&loud());
        vad.feed(&loud());
        vad.feed(&loud());
        let events = vad.flush();
        assert!(matches!(events.first(), Some(VadEvent::End { .. })));
    }
}
