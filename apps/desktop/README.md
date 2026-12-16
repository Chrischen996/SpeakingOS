# SpeakingOS Desktop (Rust / Tauri)

The desktop client (Windows and macOS): hold **Ctrl+Space** in any app, answer today's
IELTS question by voice, release to submit. The take is uploaded to the
SpeakingOS API and transcribed/assessed by the same worker pipeline as the
web app; the result appears in the window (which can hide to the tray).
The interaction model follows open-skydive's push-to-talk voice design,
and the technology follows its Windows client stack: Rust, with the
platform backends (keyboard hook, microphone) thin and the decisions
(hotkey state machine, VAD, answer flow) in tested, OS-neutral modules.

```
hold Ctrl+Space ──► WH_KEYBOARD_LL hook ──► PTT state machine
                  ──► cpal/WASAPI mic + energy VAD (levels, silence guard)
release         ──► resample 16 kHz WAV ──► API: session -> upload
                    -> poll transcribed -> confirm -> assess -> poll done
Esc             ──► cancel the take (nothing is sent)
```

## Prerequisites

- [Rust](https://rustup.rs) (stable, MSVC toolchain) — `rustup` installer.
- Microsoft C++ Build Tools (for the MSVC linker / Tauri build).
- WebView2 runtime: preinstalled on Windows 11; the NSIS installer bundles
  the bootstrapper for Windows 10.
- Node ≥ 20 only if you also run the web/worker locally from this repo —
  the desktop app itself builds with Cargo alone.
- macOS additionally needs only the Xcode Command Line Tools
  (`xcode-select --install`); the microphone permission prompt is declared
  in `src-tauri/Info.plist` and shown on first recording.
- The SpeakingOS API + worker running (`npm run dev:infra` + `npm run dev`
  from the repo root), or point the client at a deployed API in Settings.

## Develop / test / build

```powershell
cd apps\desktop\src-tauri

# unit tests for the platform-neutral core (run anywhere, incl. CI)
cargo test

# run the app (debug; serves ../ui assets, no frontend build step)
cargo run

# NSIS installer -> target\release\bundle\nsis\SpeakingOS_0.1.0_x64-setup.exe
cargo install tauri-cli --version "^2" --locked   # once
cargo tauri build
```

macOS build (same commands, bash):

```bash
cd apps/desktop/src-tauri
cargo test
cargo run
cargo install tauri-cli --version "^2" --locked   # once
cargo tauri build   # -> target/release/bundle/dmg/SpeakingOS_0.1.0_aarch64.dmg
```

Bundle targets live in per-platform config files (`tauri.windows.conf.json`
-> NSIS, `tauri.macos.conf.json` -> DMG), merged automatically by tauri-cli.

Settings (API base URL, access token, optional question ID, auto-assess
toggle) live in
the window and persist to `%APPDATA%\SpeakingOS\settings.json` on Windows
(`~/Library/Application Support/SpeakingOS/settings.json` on macOS). Paste a
JWT access token (from POST /auth/login) into Settings; it expires after
30 days. The
in-window record button works like the web recorder (click to
start/finish); the global hotkey works with the window hidden in the tray.

`.github/workflows/desktop-windows.yml` runs `cargo test` and builds both
installers: on `windows-latest` the NSIS setup (`speakingos-setup`
artifact), on `macos-latest` an Apple Silicon (arm64) DMG
(`speakingos-setup-macos` artifact) — use it as the compile gate if you
have no local Rust yet.

## How push-to-talk works

- A `WH_KEYBOARD_LL` hook thread (the same pattern as open-skydive's
  Windows monitor) observes global keyboard events. It never swallows
  input — Ctrl+Space still does whatever it normally does in the focused
  app; we only see a copy.
- On macOS the same intents come from Carbon hotkeys via Tauri's official
  global-shortcut plugin: pressed = start, released = stop, and Esc is
  armed only while a take is running (for cancel). No Accessibility
  permission is needed.
- `src/hotkey.rs` (pure, unit-tested with synthetic events) turns raw
  events into intents: chord down starts (autorepeat ignored), Space-up
  or Ctrl-release stops, Esc cancels. Space alone never starts anything.
- `src/recorder.rs` owns the cpal stream: samples are mixed to mono,
  fed to the energy VAD (`src/vad.rs`, port of the shared TS/Python VAD)
  for live levels and the near-silence guard, then resampled to 16 kHz
  and encoded as WAV (`src/wav.rs`, hand-rolled header, no extra crate)
  for the upload. Near-silent takes are never uploaded — same rule as
  the web recorder.
- The flow thread (`src/api_client.rs`) runs the session/upload/poll
  loop with blocking HTTP and emits status events to the window.

Known Windows conflict: some IME setups bind Ctrl+Space to input-method
switching. If the chord misbehaves, disable that binding in your IME
settings, or use the in-window button. (Configurable chord is future work.)
On macOS, Ctrl+Space is the default "select previous input source"
shortcut; if it does not reach the app, disable or rebind it under
System Settings -> Keyboard -> Keyboard shortcuts -> Input Sources.

## Notes and limits

- Installers are unsigned: on macOS Gatekeeper blocks the first launch —
  right-click the app -> Open (or run `xattr -dr com.apple.quarantine
  /Applications/SpeakingOS.app`). Code signing/notarization is future work.
- One session per day is enforced by the API: re-recording after the
  transcript is confirmed is rejected by the server (409) and surfaced as
  an error status, exactly like the web flow.
- Recordings queue if you finish one take while a previous assessment is
  still running; they are processed in order.
- The API currently serves a demo user without auth guards; when real
  auth lands, the token will live in the same persisted settings file.
- The takes are queued to the configured `SPEECH_PROVIDER` worker-side:
  16 kHz WAV suits every current provider, including whisper-local.
