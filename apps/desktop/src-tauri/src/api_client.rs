//! SpeakingOS practice API client + answer flow (blocking HTTP on a
//! dedicated thread — no CORS, no async runtime needed; Rust port of the
//! TypeScript `core/api-client.ts` + `core/flow.ts` from the Electron
//! predecessor).
//!
//! Flow mirrors the web recorder:
//!   POST /practice/sessions {questionId}
//!   POST /practice/sessions/:id/upload-url          -> presigned PUT
//!   PUT  <uploadUrl> <audio blob>
//!   POST /practice/sessions/:id/audio/complete {storageKey, mimeType, sizeBytes, durationMs}
//!   poll GET /practice/sessions/:id until transcribed
//!   PATCH .../transcript {text, confirmed:true}     (autoAssess only)
//!   POST .../assess
//!   poll GET ... until completed

use serde::{Deserialize, Serialize};
use std::time::Duration;

use crate::settings::DesktopSettings;
use crate::vad::SILENCE_DBFS;

// Re-exported so the recorder can hand finished takes to the flow thread.
#[derive(Debug)]
pub struct RecordingDone {
    pub wav_bytes: Vec<u8>,
    pub mime_type: String,
    pub duration_ms: u64,
    pub peak_dbfs: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayQuestion {
    pub question_id: String,
    pub content: String,
    pub topic: String,
    pub already_completed: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TodayResponse {
    new_question: TodayQuestion,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionIdResponse {
    session_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadUrlResponse {
    upload_url: String,
    storage_key: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionFeedback {
    pub band_score: f64,
    pub grammar_score: f64,
    pub vocabulary_score: f64,
    pub fluency_score: f64,
    pub coherence_score: f64,
    pub naturalness_score: f64,
    pub band7_version: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTranscript {
    pub raw_text: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionError {
    pub message: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub status: String,
    pub transcript: Option<SessionTranscript>,
    pub feedback: Option<SessionFeedback>,
    pub error: Option<SessionError>,
}

pub struct PracticeApi {
    base_url: String,
    access_token: String,
    client: reqwest::blocking::Client,
}

impl PracticeApi {
    pub fn new(base_url: &str, access_token: &str) -> Result<Self, String> {
        let client = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|e| format!("cannot build HTTP client: {e}"))?;
        Ok(PracticeApi {
            base_url: base_url.trim_end_matches('/').to_string(),
            access_token: access_token.trim().to_string(),
            client,
        })
    }

    /// Attach the bearer token. API calls only — never the presigned
    /// storage PUT, whose URL carries its own signature.
    fn authed(
        &self,
        request: reqwest::blocking::RequestBuilder,
    ) -> reqwest::blocking::RequestBuilder {
        if self.access_token.is_empty() {
            request
        } else {
            request.bearer_auth(&self.access_token)
        }
    }

    fn friendly(&self, error: &reqwest::Error) -> String {
        if error.is_connect() {
            format!(
                "Cannot reach the SpeakingOS API at {} ({error}). Is it running? Check the API base URL in Settings.",
                self.base_url
            )
        } else {
            error.to_string()
        }
    }

    fn check<T>(response: reqwest::blocking::Response) -> Result<T, String>
    where
        T: serde::de::DeserializeOwned,
    {
        let status = response.status();
        if !status.is_success() {
            let detail = response.text().unwrap_or_default();
            let detail: String = detail.chars().take(300).collect();
            return Err(format!("SpeakingOS API failed with HTTP {status}: {detail}"));
        }
        response
            .json::<T>()
            .map_err(|e| format!("unexpected API response: {e}"))
    }

    fn post_json<T>(&self, path: &str, body: serde_json::Value) -> Result<T, String>
    where
        T: serde::de::DeserializeOwned,
    {
        let url = format!("{}{}", self.base_url, path);
        let response = self
            .authed(self.client.post(&url))
            .json(&body)
            .send()
            .map_err(|e| self.friendly(&e))?;
        Self::check(response)
    }

    fn post_empty<T>(&self, path: &str) -> Result<T, String>
    where
        T: serde::de::DeserializeOwned,
    {
        let url = format!("{}{}", self.base_url, path);
        let response = self.authed(self.client.post(&url)).send().map_err(|e| self.friendly(&e))?;
        Self::check(response)
    }

    fn get_json<T>(&self, path: &str) -> Result<T, String>
    where
        T: serde::de::DeserializeOwned,
    {
        let url = format!("{}{}", self.base_url, path);
        let response = self.authed(self.client.get(&url)).send().map_err(|e| self.friendly(&e))?;
        Self::check(response)
    }

    pub fn get_today(&self) -> Result<TodayQuestion, String> {
        let data: TodayResponse = self.get_json("/practice/today")?;
        Ok(data.new_question)
    }

    pub fn create_session(&self, question_id: &str) -> Result<String, String> {
        let data: SessionIdResponse =
            self.post_json("/practice/sessions", serde_json::json!({ "questionId": question_id }))?;
        Ok(data.session_id)
    }

    pub fn create_upload_url(&self, session_id: &str) -> Result<(String, String), String> {
        let data: UploadUrlResponse =
            self.post_empty(&format!("/practice/sessions/{session_id}/upload-url"))?;
        Ok((data.upload_url, data.storage_key))
    }

    pub fn upload_audio(&self, upload_url: &str, bytes: &[u8], mime_type: &str) -> Result<(), String> {
        let response = self
            .client
            .put(upload_url)
            .header(reqwest::header::CONTENT_TYPE, mime_type)
            .body(bytes.to_vec())
            .send()
            .map_err(|e| format!("Audio upload failed ({e})"))?;
        if response.status().is_success() {
            Ok(())
        } else {
            Err(format!("Audio upload failed with HTTP {}", response.status()))
        }
    }

    pub fn complete_audio(
        &self,
        session_id: &str,
        storage_key: &str,
        mime_type: &str,
        size_bytes: usize,
        duration_ms: u64,
    ) -> Result<(), String> {
        let _: serde_json::Value = self.post_json(
            &format!("/practice/sessions/{session_id}/audio/complete"),
            serde_json::json!({
                "storageKey": storage_key,
                "mimeType": mime_type,
                "sizeBytes": size_bytes,
                "durationMs": duration_ms,
            }),
        )?;
        Ok(())
    }

    pub fn get_session(&self, session_id: &str) -> Result<SessionView, String> {
        self.get_json(&format!("/practice/sessions/{session_id}"))
    }

    pub fn confirm_transcript(&self, session_id: &str, text: &str) -> Result<(), String> {
        let _: serde_json::Value = self.post_json(
            &format!("/practice/sessions/{session_id}/transcript"),
            serde_json::json!({ "text": text, "confirmed": true }),
        )?;
        Ok(())
    }

    pub fn assess(&self, session_id: &str) -> Result<(), String> {
        let _: serde_json::Value = self.post_empty(&format!("/practice/sessions/{session_id}/assess"))?;
        Ok(())
    }
}

/// The API accepts 5_000..=90_000 ms (shared schema); clamp like the web flow.
pub fn clamp_duration_ms(ms: u64) -> u64 {
    ms.min(90_000).max(5_000)
}

/// One finished take -> upload/transcribe/(confirm+assess). Status values
/// are emitted as JSON payloads shaped like the frontend's FlowStatus:
/// {kind:"uploading"|"transcribing"|"assessing", sessionId},
/// {kind:"transcript", sessionId, text},
/// {kind:"done", sessionId, transcript, feedback},
/// {kind:"error", message}.
pub fn run_flow(
    api: &PracticeApi,
    settings: &DesktopSettings,
    recording: RecordingDone,
    emit: &dyn Fn(serde_json::Value),
) {
    match run_flow_inner(api, settings, &recording, emit) {
        Ok(()) => {}
        Err(message) => emit(serde_json::json!({ "kind": "error", "message": message })),
    }
}

fn run_flow_inner(
    api: &PracticeApi,
    settings: &DesktopSettings,
    recording: &RecordingDone,
    emit: &dyn Fn(serde_json::Value),
) -> Result<(), String> {
    // Near-silence guard (same rule as the web recorder): nothing is
    // uploaded, no cloud STT is billed for room tone.
    if recording.peak_dbfs <= SILENCE_DBFS {
        emit(serde_json::json!({
            "kind": "no-speech",
            "message": "No speech was detected in that recording. Check your microphone, move closer, and try again.",
        }));
        return Ok(());
    }
    let question_id = if !settings.question_id.is_empty() {
        settings.question_id.clone()
    } else {
        api.get_today()?.question_id
    };
    let session_id = api.create_session(&question_id)?;

    emit(serde_json::json!({ "kind": "uploading", "sessionId": session_id }));
    let (upload_url, storage_key) = api.create_upload_url(&session_id)?;
    api.upload_audio(&upload_url, &recording.wav_bytes, &recording.mime_type)?;
    api.complete_audio(
        &session_id,
        &storage_key,
        &recording.mime_type,
        recording.wav_bytes.len(),
        clamp_duration_ms(recording.duration_ms),
    )?;

    emit(serde_json::json!({ "kind": "transcribing", "sessionId": session_id }));
    let transcribed = wait_for_session(api, &session_id, |s| {
        s.status == "transcribed" && s.transcript.as_ref().map(|t| !t.raw_text.is_empty()).unwrap_or(false)
    })?;
    let text = transcribed.transcript.map(|t| t.raw_text).unwrap_or_default();
    if !settings.auto_assess {
        emit(serde_json::json!({ "kind": "transcript", "sessionId": session_id, "text": text }));
        return Ok(());
    }

    emit(serde_json::json!({ "kind": "assessing", "sessionId": session_id }));
    api.confirm_transcript(&session_id, &text)?;
    api.assess(&session_id)?;
    let completed = wait_for_session(api, &session_id, |s| s.status == "completed" && s.feedback.is_some())?;
    emit(serde_json::json!({
        "kind": "done",
        "sessionId": session_id,
        "transcript": text,
        "feedback": completed.feedback,
    }));
    Ok(())
}

fn wait_for_session(
    api: &PracticeApi,
    session_id: &str,
    done: impl Fn(&SessionView) -> bool,
) -> Result<SessionView, String> {
    for _ in 0..60 {
        let session = api.get_session(session_id)?;
        if session.status == "failed" {
            let message = session
                .error
                .as_ref()
                .and_then(|e| e.message.clone())
                .unwrap_or_else(|| "Processing failed on the server.".to_string());
            return Err(message);
        }
        if done(&session) {
            return Ok(session);
        }
        std::thread::sleep(Duration::from_secs(2));
    }
    Err("Processing took too long. Open the web app to check on this session.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn near_silent_takes_never_reach_the_api() {
        // Base URL points nowhere: if the guard failed, run_flow would
        // emit an "error" (cannot reach) instead of "no-speech".
        let api = PracticeApi::new("http://127.0.0.1:1/api/v1", "").unwrap();
        // RefCell: run_flow takes &dyn Fn, and a closure mutating a
        // captured Vec would be FnMut, which does not coerce to Fn.
        let seen = std::cell::RefCell::new(Vec::new());
        run_flow(
            &api,
            &DesktopSettings::default(),
            RecordingDone {
                wav_bytes: vec![0u8; 64],
                mime_type: "audio/wav".to_string(),
                duration_ms: 30_000,
                peak_dbfs: -80.0,
            },
            &|v| seen.borrow_mut().push(v),
        );
        let seen = seen.into_inner();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0]["kind"], "no-speech");
    }

    #[test]
    fn clamps_duration_to_api_window() {
        assert_eq!(clamp_duration_ms(0), 5_000);
        assert_eq!(clamp_duration_ms(2_000), 5_000);
        assert_eq!(clamp_duration_ms(30_000), 30_000);
        assert_eq!(clamp_duration_ms(300_000), 90_000);
    }

    #[test]
    fn api_shapes_match_the_web_contract() {
        let today: TodayResponse = serde_json::from_str(
            r#"{"date":"2026-12-16","newQuestion":{"questionId":"q1","part":"part1","topic":"food","difficulty":1,"content":"Why coffee?","alreadyCompleted":false}}"#,
        )
        .unwrap();
        assert_eq!(today.new_question.question_id, "q1");

        let session: SessionView = serde_json::from_str(
            r#"{"id":"s1","status":"completed","transcript":{"rawText":"hi","confirmed":true},"feedback":{"bandScore":7,"grammarScore":6.5,"vocabularyScore":7,"fluencyScore":7,"coherenceScore":7,"naturalnessScore":7,"grammarComments":"ok","vocabularySuggestions":"ok","nativeVersion":"x","band7Version":"y"}}"#,
        )
        .unwrap();
        assert_eq!(session.transcript.unwrap().raw_text, "hi");
        let feedback = session.feedback.unwrap();
        assert_eq!(feedback.band_score, 7.0);
        assert_eq!(feedback.band7_version, "y");
    }
}
