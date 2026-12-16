//! Global keyboard hook for push-to-talk.
//!
//! Windows: WH_KEYBOARD_LL on its own thread with a message loop — the
//! same pattern (and windows-crate usage) as open-skydive's Windows
//! client monitor. The hook never swallows input (always CallNextHookEx):
//! Ctrl+Space still does whatever it normally does in the focused app;
//! we only observe a copy of the events.
//!
//! Other platforms: no hook (the in-window button still records, and the
//! flow is identical). `start` returns `Ok(None)` there.

use std::sync::mpsc::Sender;

use crate::hotkey::RawKeyEvent;

pub struct HookHandle {
    #[cfg(windows)]
    thread_id: u32,
}

impl HookHandle {
    pub fn stop(&self) {
        #[cfg(windows)]
        {
            use windows::Win32::Foundation::{LPARAM, WPARAM};
            use windows::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_QUIT};
            // SAFETY: ends the hook thread's message loop; it unhooks itself.
            unsafe {
                let _ = PostThreadMessageW(self.thread_id, WM_QUIT, WPARAM(0), LPARAM(0));
            }
        }
    }
}

/// Start observing global keyboard events. `Ok(Some(handle))` on Windows
/// when the hook is installed; `Ok(None)` on other platforms.
pub fn start(tx: Sender<RawKeyEvent>) -> Result<Option<HookHandle>, String> {
    #[cfg(windows)]
    {
        imp::start(tx).map(Some)
    }
    #[cfg(not(windows))]
    {
        let _ = tx;
        Ok(None)
    }
}

#[cfg(windows)]
mod imp {
    use super::HookHandle;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::{channel, Sender};
    use std::sync::{Mutex, OnceLock};
    use std::time::Duration;

    use windows::Win32::Foundation::{HINSTANCE, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, DispatchMessageW, GetMessageW, HC_ACTION, KBDLLHOOKSTRUCT, MSG,
        PostThreadMessageW, SetWindowsHookExW, TranslateMessage, UnhookWindowsHookEx,
        WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_QUIT, WM_SYSKEYDOWN, WM_SYSKEYUP,
    };

    use crate::hotkey::{RawKey, RawKeyEvent};

    const VK_SPACE: u32 = 0x20;
    const VK_ESCAPE: u32 = 0x1B;
    const VK_LCONTROL: u32 = 0xA2;
    const VK_RCONTROL: u32 = 0xA3;

    static SINK: OnceLock<Mutex<Option<Sender<RawKeyEvent>>>> = OnceLock::new();
    static CTRL_HELD: AtomicBool = AtomicBool::new(false);

    fn forward(event: Option<RawKeyEvent>) {
        let Some(event) = event else { return };
        let Some(sink) = SINK.get() else { return };
        if let Ok(guard) = sink.lock() {
            if let Some(tx) = guard.as_ref() {
                let _ = tx.send(event);
            }
        }
    }

    /// Hook data -> normalized event (ctrl state tracked here, on the hook
    /// thread, so Space events carry the modifier state at that moment).
    fn convert(wparam: u32, vk: u32) -> Option<RawKeyEvent> {
        let down = match wparam {
            WM_KEYDOWN | WM_SYSKEYDOWN => true,
            WM_KEYUP | WM_SYSKEYUP => false,
            _ => return None,
        };
        let key = match vk {
            VK_SPACE => RawKey::Space,
            VK_LCONTROL | VK_RCONTROL => RawKey::Control,
            VK_ESCAPE => RawKey::Escape,
            _ => RawKey::Other,
        };
        if key == RawKey::Control {
            CTRL_HELD.store(down, Ordering::SeqCst);
        }
        Some(RawKeyEvent {
            key,
            down,
            ctrl: CTRL_HELD.load(Ordering::SeqCst),
        })
    }

    unsafe extern "system" fn keyboard(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code == HC_ACTION as i32 {
            // SAFETY: for HC_ACTION, lparam points to a KBDLLHOOKSTRUCT.
            let k = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
            forward(convert(wparam.0 as u32, k.vkCode));
        }
        // SAFETY: always pass the event on; the hook never swallows input.
        unsafe { CallNextHookEx(None, code, wparam, lparam) }
    }

    pub fn start(tx: Sender<RawKeyEvent>) -> Result<HookHandle, String> {
        let sink = SINK.get_or_init(|| Mutex::new(None));
        *sink.lock().map_err(|_| "hook: poisoned".to_string())? = Some(tx);
        let (ready_tx, ready_rx) = channel::<Result<u32, String>>();
        std::thread::Builder::new()
            .name("speakingos-keyboard-hook".to_string())
            .spawn(move || {
                // SAFETY: the hook is installed and removed on this thread,
                // which runs the message loop the hook needs.
                unsafe {
                    let module = GetModuleHandleW(None).ok().map(|m| HINSTANCE(m.0));
                    let hook = match SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), module, 0) {
                        Ok(h) => h,
                        Err(e) => {
                            let _ = ready_tx.send(Err(format!("cannot install keyboard hook: {e}")));
                            return;
                        }
                    };
                    let _ = ready_tx.send(Ok(GetCurrentThreadId()));
                    let mut msg = MSG::default();
                    loop {
                        // GetMessageW: >0 message, 0 = WM_QUIT, -1 = error.
                        // Never spin on -1.
                        match GetMessageW(&mut msg, None, 0, 0).0 {
                            0 => break,
                            -1 => break,
                            _ => {
                                let _ = TranslateMessage(&msg);
                                DispatchMessageW(&msg);
                            }
                        }
                    }
                    let _ = UnhookWindowsHookEx(hook);
                }
            })
            .map_err(|e| format!("hook thread spawn failed: {e}"))?;
        let thread_id = ready_rx
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| "hook thread did not start".to_string())??;
        Ok(HookHandle { thread_id })
    }

    impl Drop for HookHandle {
        fn drop(&mut self) {
            if let Some(sink) = SINK.get() {
                if let Ok(mut guard) = sink.lock() {
                    *guard = None;
                }
            }
            // SAFETY: ends the hook thread's message loop; it unhooks itself.
            unsafe {
                let _ = PostThreadMessageW(self.thread_id, WM_QUIT, WPARAM(0), LPARAM(0));
            }
        }
    }
}
