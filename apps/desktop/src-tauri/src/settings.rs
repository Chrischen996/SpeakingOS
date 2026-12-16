//! Desktop settings persisted as JSON. Paths are hand-rolled from env
//! vars (no extra crate): `%APPDATA%\SpeakingOS` on Windows,
//! `~/Library/Application Support/SpeakingOS` on macOS,
//! `$XDG_CONFIG_HOME/SpeakingOS` (or `~/.config/SpeakingOS`) elsewhere.
//!
//! The SpeakingOS API currently serves a demo user without auth guards,
//! so there is no token here yet — when real auth lands, the access token
//! belongs in this struct, stored only on disk.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopSettings {
    /// SpeakingOS API base, including the /api/v1 prefix.
    pub api_base_url: String,
    /// Bearer access token (from POST /auth/login); empty = send no header.
    pub access_token: String,
    /// Empty = today's question (from GET /practice/today).
    pub question_id: String,
    /// Confirm the transcript as-is and assess automatically after a take.
    pub auto_assess: bool,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        DesktopSettings {
            api_base_url: "http://localhost:3001/api/v1".to_string(),
            question_id: String::new(),
            access_token: String::new(),
            auto_assess: true,
        }
    }
}

/// Coerce loaded/patched settings into valid ones (same rules as the
/// TypeScript predecessor): strip trailing slashes, trim the question id,
/// require an http(s) base URL.
pub fn normalize_settings(input: DesktopSettings) -> Result<DesktopSettings, String> {
    let mut s = input;
    s.api_base_url = s.api_base_url.trim().trim_end_matches('/').to_string();
    s.question_id = s.question_id.trim().to_string();
    s.access_token = s.access_token.trim().to_string();
    if !(s.api_base_url.starts_with("http://") || s.api_base_url.starts_with("https://"))
        || !s.api_base_url.contains("://")
    {
        return Err(format!(
            "apiBaseUrl must be an http(s) URL, got {:?}",
            s.api_base_url
        ));
    }
    Ok(s)
}

pub fn config_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return PathBuf::from(appdata).join("SpeakingOS");
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join("Library/Application Support/SpeakingOS");
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
            if !xdg.is_empty() {
                return PathBuf::from(xdg).join("SpeakingOS");
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join(".config/SpeakingOS");
        }
    }
    std::env::temp_dir().join("SpeakingOS")
}

pub fn settings_path() -> PathBuf {
    config_dir().join("settings.json")
}

pub fn load() -> DesktopSettings {
    let path = settings_path();
    match std::fs::read_to_string(&path) {
        Ok(raw) => match serde_json::from_str::<DesktopSettings>(&raw) {
            Ok(parsed) => normalize_settings(parsed).unwrap_or_else(|e| {
                eprintln!("[speakingos-desktop] ignoring invalid settings ({e}); using defaults");
                DesktopSettings::default()
            }),
            Err(e) => {
                eprintln!("[speakingos-desktop] ignoring unparseable settings ({e}); using defaults");
                DesktopSettings::default()
            }
        },
        Err(_) => DesktopSettings::default(),
    }
}

pub fn save(settings: &DesktopSettings) -> Result<(), String> {
    let path = settings_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("cannot create settings dir: {e}"))?;
    }
    let raw = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    std::fs::write(&path, raw).map_err(|e| format!("cannot write settings: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_sane() {
        let s = DesktopSettings::default();
        assert_eq!(s.api_base_url, "http://localhost:3001/api/v1");
        assert!(s.question_id.is_empty());
        assert!(s.auto_assess);
        assert!(s.access_token.is_empty());
    }

    #[test]
    fn normalize_strips_slashes_and_trims() {
        let s = normalize_settings(DesktopSettings {
            api_base_url: "http://localhost:3001/api/v1///".to_string(),
            question_id: "  q-1 ".to_string(),
            access_token: "  tok ".to_string(),
            auto_assess: false,
        })
        .unwrap();
        assert_eq!(s.api_base_url, "http://localhost:3001/api/v1");
        assert_eq!(s.question_id, "q-1");
        assert!(!s.auto_assess);
        assert_eq!(s.access_token, "tok");
    }

    #[test]
    fn rejects_non_http_base_urls() {
        let bad = DesktopSettings {
            api_base_url: "ftp://x.local/api".to_string(),
            ..DesktopSettings::default()
        };
        assert!(normalize_settings(bad).is_err());
    }

    #[test]
    fn partial_json_gets_defaults() {
        let s: DesktopSettings = serde_json::from_str(r#"{"questionId":"q9"}"#).unwrap();
        assert_eq!(s.question_id, "q9");
        assert_eq!(s.api_base_url, DesktopSettings::default().api_base_url);
    }
}
