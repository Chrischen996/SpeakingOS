//! SpeakingOS for Windows — Tauri shell.
//!
//! Hold Ctrl+Space anywhere (global WH_KEYBOARD_LL hook, observing only)
//! and the recorder thread captures the microphone with VAD levels; on
//! release the flow thread uploads the take to the SpeakingOS API and
//! reports transcript/assessment back to the window. Closing the window
//! hides it to the tray; recording keeps working. The decisions live in
//! the platform-neutral modules (hotkey, vad, wav, api_client, settings)
//! with unit tests; this file only wires Tauri, threads and channels.

mod api_client;
mod hotkey;
mod recorder;
mod settings;
mod vad;
mod wav;
mod win_hook;

use std::sync::{mpsc, Arc, Mutex};

use tauri::{
    menu::{Menu, MenuItem},
    tray::{TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, State,
};

use api_client::{PracticeApi, RecordingDone, TodayQuestion};
use hotkey::{PushToTalkMachine, RawKeyEvent};
use recorder::{EventFn, RecorderCmd, StartedBy};
use settings::DesktopSettings;

pub struct AppState {
    settings: Arc<Mutex<DesktopSettings>>,
    recorder_tx: mpsc::Sender<RecorderCmd>,
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> DesktopSettings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn set_settings(
    state: State<'_, AppState>,
    settings: DesktopSettings,
) -> Result<DesktopSettings, String> {
    let normalized = settings::normalize_settings(settings)?;
    settings::save(&normalized)?;
    *state.settings.lock().unwrap() = normalized.clone();
    Ok(normalized)
}

#[tauri::command]
async fn get_today(state: State<'_, AppState>) -> Result<TodayQuestion, String> {
    let base_url = state.settings.lock().unwrap().api_base_url.clone();
    let access_token = state.settings.lock().unwrap().access_token.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        PracticeApi::new(&base_url, &access_token).and_then(|api| api.get_today())
    })
    .await
    .map_err(|e| e.to_string())?;
    result
}

#[tauri::command]
fn start_recording(state: State<'_, AppState>, started_by: Option<String>) -> Result<(), String> {
    let by = if started_by.as_deref() == Some("hotkey") {
        StartedBy::Hotkey
    } else {
        StartedBy::Manual
    };
    state
        .recorder_tx
        .send(RecorderCmd::Start { by })
        .map_err(|_| "recorder thread is gone".to_string())
}

#[tauri::command]
fn stop_recording(state: State<'_, AppState>) -> Result<(), String> {
    state
        .recorder_tx
        .send(RecorderCmd::Stop)
        .map_err(|_| "recorder thread is gone".to_string())
}

#[tauri::command]
fn cancel_recording(state: State<'_, AppState>) -> Result<(), String> {
    state
        .recorder_tx
        .send(RecorderCmd::Cancel)
        .map_err(|_| "recorder thread is gone".to_string())
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// macOS: register the Ctrl+Space push-to-talk chord with the
/// global-shortcut plugin (its event handler is installed in `run()`).
#[cfg(target_os = "macos")]
fn register_mac_hotkey(app: &tauri::App, emit: &EventFn) {
    use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

    let chord = Shortcut::new(Some(Modifiers::CONTROL), Code::Space);
    match app.handle().global_shortcut().register(chord) {
        Ok(()) => emit("hotkey:mode", serde_json::json!({ "mode": "hook" })),
        Err(message) => emit(
            "hotkey:mode",
            serde_json::json!({ "mode": "none", "message": message.to_string() }),
        ),
    }
}

fn build_tray(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let open = MenuItem::with_id(app, "open", "Open recorder", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit SpeakingOS", true, None::<&str>)?;
    let menu = Menu::new(app)?;
    menu.append(&open)?;
    menu.append(&quit)?;
    // The bundled app icon doubles as the tray icon (tauri-build embeds
    // bundle.icon; no runtime image decoding needed).
    let icon = app
        .default_window_icon()
        .ok_or("no default window icon configured")?
        .clone();
    TrayIconBuilder::with_id("main")
        .icon(icon)
        .menu(&menu)
        .tooltip("SpeakingOS — hold Ctrl+Space to record an answer")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::DoubleClick { .. } = event {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let settings = Arc::new(Mutex::new(settings::load()));
    let (rec_cmd_tx, rec_cmd_rx) = mpsc::channel::<RecorderCmd>();
    let (done_tx, done_rx) = mpsc::channel::<RecordingDone>();
    let hook_rec_tx = rec_cmd_tx.clone();

    let state = AppState {
        settings: Arc::clone(&settings),
        recorder_tx: rec_cmd_tx,
    };

    let mut builder = tauri::Builder::default();

    // macOS global push-to-talk: Carbon hotkeys via the official
    // global-shortcut plugin (pressed/released map to start/stop; Esc is
    // registered only while a take runs, for cancel). Windows uses the
    // WH_KEYBOARD_LL hook in win_hook.rs instead.
    #[cfg(target_os = "macos")]
    {
        use tauri_plugin_global_shortcut::{
            Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState,
        };
        let tx = hook_rec_tx.clone();
        builder = builder.plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    let chord = Shortcut::new(Some(Modifiers::CONTROL), Code::Space);
                    let esc = Shortcut::new(None, Code::Escape);
                    if *shortcut == esc && event.state() == ShortcutState::Pressed {
                        let _ = tx.send(RecorderCmd::Cancel);
                        let _ = app.global_shortcut().unregister(esc);
                    } else if *shortcut == chord {
                        match event.state() {
                            ShortcutState::Pressed => {
                                let _ = tx.send(RecorderCmd::Start { by: StartedBy::Hotkey });
                                let _ = app.global_shortcut().register(esc);
                            }
                            ShortcutState::Released => {
                                let _ = tx.send(RecorderCmd::Stop);
                                let _ = app.global_shortcut().unregister(esc);
                            }
                        }
                    }
                })
                .build(),
        );
    }

    builder
        .manage(state)
        .setup(move |app| {
            let handle = app.handle().clone();
            let emit: EventFn = Arc::new(move |name: &str, payload: serde_json::Value| {
                let _ = handle.emit(name, payload);
            });

            // Flow thread: finished takes -> upload/transcribe/assess.
            let flow_settings = Arc::clone(&settings);
            let flow_emit = Arc::clone(&emit);
            std::thread::Builder::new()
                .name("speakingos-flow".to_string())
                .spawn(move || {
                    while let Ok(recording) = done_rx.recv() {
                        let snapshot = flow_settings.lock().unwrap().clone();
                        match PracticeApi::new(&snapshot.api_base_url, &snapshot.access_token) {
                            Ok(api) => api_client::run_flow(&api, &snapshot, recording, &|value| {
                                flow_emit("flow:status", value)
                            }),
                            Err(message) => {
                                flow_emit(
                                    "flow:status",
                                    serde_json::json!({ "kind": "error", "message": message }),
                                );
                            }
                        }
                    }
                })
                .ok();

            // Recorder thread (owns the cpal stream).
            recorder::spawn_recorder(rec_cmd_rx, done_tx, Arc::clone(&emit));

            // Global push-to-talk hook (Windows). Intents are translated
            // by the pure state machine on a dispatcher thread.
            let (raw_tx, raw_rx) = mpsc::channel::<RawKeyEvent>();
            match win_hook::start(raw_tx) {
                Ok(Some(handle)) => {
                    // The hook must live for the whole app lifetime.
                    let _ = Box::leak(Box::new(handle));
                    emit(
                        "hotkey:mode",
                        serde_json::json!({ "mode": "hook" }),
                    );
                    let dispatcher_tx = hook_rec_tx.clone();
                    std::thread::Builder::new()
                        .name("speakingos-hotkey".to_string())
                        .spawn(move || {
                            let mut machine = PushToTalkMachine::default();
                            for event in raw_rx {
                                for intent in machine.handle(event) {
                                    let cmd = match intent {
                                        hotkey::PttIntent::Start => {
                                            RecorderCmd::Start { by: StartedBy::Hotkey }
                                        }
                                        hotkey::PttIntent::Stop => RecorderCmd::Stop,
                                        hotkey::PttIntent::Cancel => RecorderCmd::Cancel,
                                    };
                                    let _ = dispatcher_tx.send(cmd);
                                }
                            }
                        })
                        .ok();
                }
                Ok(None) => {
                    // On macOS the global-shortcut plugin reports the
                    // mode after registering the chord (below).
                    #[cfg(not(target_os = "macos"))]
                    emit(
                        "hotkey:mode",
                        serde_json::json!({ "mode": "none" }),
                    );
                }
                Err(message) => {
                    eprintln!("[speakingos-desktop] keyboard hook unavailable: {message}");
                    emit(
                        "hotkey:mode",
                        serde_json::json!({ "mode": "none", "message": message }),
                    );
                }
            }

            #[cfg(target_os = "macos")]
            register_mac_hotkey(app, &emit);

            build_tray(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            set_settings,
            get_today,
            start_recording,
            stop_recording,
            cancel_recording
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // Hide to the tray instead of quitting; push-to-talk
                // keeps working while hidden.
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running SpeakingOS desktop");
}
