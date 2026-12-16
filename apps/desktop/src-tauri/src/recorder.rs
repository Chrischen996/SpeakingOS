//! Microphone recording on a dedicated thread (cpal/WASAPI), feeding the
//! shared energy VAD for live levels and the near-silence guard.
//!
//! One thread owns the cpal stream end-to-end (it is created, drained and
//! dropped there): it receives Start/Stop/Cancel commands, polls the
//! audio callback's buffer every ~30 ms, resamples the finished take to
//! 16 kHz mono WAV and hands it to the flow thread. Hotkey intents and
//! UI buttons drive the same commands.

use std::sync::{mpsc::Receiver, mpsc::Sender, Arc, Mutex};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

use crate::api_client::RecordingDone;
use crate::vad::{peak_dbfs as windowed_peak_dbfs, rms_dbfs, EnergyVad, VadConfig, VadEvent};
use crate::wav;

pub type EventFn = Arc<dyn Fn(&str, serde_json::Value) + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StartedBy {
    Manual,
    Hotkey,
}

impl StartedBy {
    pub fn as_str(&self) -> &'static str {
        match self {
            StartedBy::Manual => "manual",
            StartedBy::Hotkey => "hotkey",
        }
    }
}

pub enum RecorderCmd {
    Start { by: StartedBy },
    Stop,
    Cancel,
}

struct ActiveTake {
    stream: cpal::Stream,
    buffer: Arc<Mutex<Vec<f32>>>,
    drained: usize,
    rate: u32,
    vad: EnergyVad,
    peak_dbfs: f64,
    latest_dbfs: f64,
    speech_detected: bool,
    started: Instant,
    last_emit: Instant,
    by: StartedBy,
}

trait ToF32 {
    fn to_f32(self) -> f32;
}
impl ToF32 for f32 {
    fn to_f32(self) -> f32 {
        self
    }
}
impl ToF32 for i16 {
    fn to_f32(self) -> f32 {
        self as f32 / 32768.0
    }
}
impl ToF32 for u16 {
    fn to_f32(self) -> f32 {
        (self as f32 - 32768.0) / 32768.0
    }
}

fn build_stream(
    buffer: Arc<Mutex<Vec<f32>>>,
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    format: cpal::SampleFormat,
) -> Result<cpal::Stream, String> {
    let channels = config.channels as usize;
    macro_rules! build {
        ($ty:ty) => {{
            let buf = Arc::clone(&buffer);
            device.build_input_stream(
                config,
                move |data: &[$ty], _info: &cpal::InputCallbackInfo| {
                    if data.is_empty() {
                        return;
                    }
                    let mut guard = buf.lock().unwrap();
                    for frame in data.chunks_exact(channels) {
                        let sum: f32 = frame.iter().map(|s| (*s).to_f32()).sum();
                        guard.push(sum / channels as f32);
                    }
                },
                move |err| eprintln!("[speakingos-desktop] audio stream error: {err}"),
                None,
            )
        }};
    }
    match format {
        cpal::SampleFormat::F32 => build!(f32),
        cpal::SampleFormat::I16 => build!(i16),
        cpal::SampleFormat::U16 => build!(u16),
        other => return Err(format!("unsupported microphone sample format: {other:?}")),
    }
    .map_err(|e| format!("microphone open failed: {e}"))
}

fn start_take(by: StartedBy, emit: &EventFn) -> Result<ActiveTake, String> {
    let host = cpal::default_host();
    let device = host
        .default_input_device()
        .ok_or_else(|| "no microphone found (default input device unavailable)".to_string())?;
    let supported = device
        .default_input_config()
        .map_err(|e| format!("cannot read microphone config: {e}"))?;
    let format = supported.sample_format();
    let config = supported.config();
    let rate = config.sample_rate.0;
    let buffer = Arc::new(Mutex::new(Vec::<f32>::new()));
    let stream = build_stream(Arc::clone(&buffer), &device, &config, format)?;
    stream.play().map_err(|e| format!("microphone start failed: {e}"))?;
    emit(
        "recording:state",
        serde_json::json!({ "recording": true, "startedBy": by.as_str() }),
    );
    Ok(ActiveTake {
        stream,
        buffer,
        drained: 0,
        rate,
        vad: EnergyVad::new(rate, VadConfig::desktop_recorder()),
        peak_dbfs: -120.0,
        latest_dbfs: -120.0,
        speech_detected: false,
        started: Instant::now(),
        last_emit: Instant::now(),
        by,
    })
}

/// Drain newly captured samples into the VAD; emit throttled level events.
fn drain(take: &mut ActiveTake, emit: &EventFn, final_drain: bool) {
    let chunk: Vec<i16> = {
        let guard = take.buffer.lock().unwrap();
        if take.drained >= guard.len() {
            Vec::new()
        } else {
            guard[take.drained..]
                .iter()
                .map(|s| wav::f32_to_pcm16(*s))
                .collect()
        }
    };
    if !chunk.is_empty() {
        take.drained += chunk.len();
        let db = rms_dbfs(&chunk);
        take.latest_dbfs = db;
        if db > take.peak_dbfs {
            take.peak_dbfs = db;
        }
        for event in take.vad.feed(&chunk) {
            if matches!(event, VadEvent::Start { .. }) {
                take.speech_detected = true;
            }
        }
    }
    let now = Instant::now();
    if final_drain || now.duration_since(take.last_emit) >= Duration::from_millis(100) {
        take.last_emit = now;
        emit(
            "recording:level",
            serde_json::json!({
                "dbfs": take.latest_dbfs,
                "peakDbfs": take.peak_dbfs,
                "speechDetected": take.speech_detected,
                "elapsedMs": take.started.elapsed().as_millis() as u64,
            }),
        );
    }
}

fn finish_take(
    take: ActiveTake,
    submit: bool,
    done_tx: &Sender<RecordingDone>,
    emit: &EventFn,
) {
    let ActiveTake {
        stream,
        buffer,
        rate,
        peak_dbfs,
        by,
        ..
    } = take;
    // Dropping the stream here (recorder thread) ends capture before the
    // buffer snapshot below, so no samples arrive after we read them.
    drop(stream);
    let samples: Vec<f32> = buffer.lock().unwrap().clone();
    if submit && !samples.is_empty() {
        let duration_ms = (samples.len() as u64 * 1000) / rate.max(1) as u64;
        let resampled = wav::resample_linear(&samples, rate, 16000);
        let pcm16: Vec<i16> = resampled.iter().map(|s| wav::f32_to_pcm16(*s)).collect();
        let wav_bytes = wav::encode_wav_pcm16(&pcm16, 16000);
        // Final peak from the complete take (the live drained peak can
        // miss the last ~30 ms before release).
        let peak_dbfs = peak_dbfs.max(windowed_peak_dbfs(&pcm16, 16000));
        let _ = done_tx.send(RecordingDone {
            wav_bytes,
            mime_type: "audio/wav".to_string(),
            duration_ms,
            peak_dbfs,
        });
    }
    emit(
        "recording:state",
        serde_json::json!({ "recording": false, "startedBy": by.as_str() }),
    );
}

pub fn spawn_recorder(
    cmd_rx: Receiver<RecorderCmd>,
    done_tx: Sender<RecordingDone>,
    emit: EventFn,
) -> std::thread::JoinHandle<()> {
    std::thread::Builder::new()
        .name("speakingos-recorder".to_string())
        .spawn(move || {
            let mut active: Option<ActiveTake> = None;
            loop {
                match cmd_rx.recv_timeout(Duration::from_millis(30)) {
                    Ok(RecorderCmd::Start { by }) => {
                        if active.is_none() {
                            match start_take(by, &emit) {
                                Ok(take) => active = Some(take),
                                Err(message) => {
                                    emit(
                                        "flow:status",
                                        serde_json::json!({ "kind": "error", "message": message }),
                                    );
                                }
                            }
                        }
                    }
                    Ok(RecorderCmd::Stop) => {
                        if let Some(take) = active.take() {
                            finish_take(take, true, &done_tx, &emit);
                        }
                    }
                    Ok(RecorderCmd::Cancel) => {
                        if let Some(take) = active.take() {
                            finish_take(take, false, &done_tx, &emit);
                        }
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                }
                if let Some(take) = active.as_mut() {
                    drain(take, &emit, false);
                }
                let over_limit = active
                    .as_ref()
                    .map(|take| take.started.elapsed() >= Duration::from_secs(90))
                    .unwrap_or(false);
                if over_limit {
                    if let Some(take) = active.take() {
                        finish_take(take, true, &done_tx, &emit);
                    }
                }
            }
        })
        .expect("spawn recorder thread")
}
