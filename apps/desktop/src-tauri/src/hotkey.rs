//! Push-to-talk hotkey decisions, OS-neutral and pure (the same split
//! open-skydive uses for its Windows client: everything that decides
//! something is tested on any OS; the platform module only calls OS APIs).
//!
//! The Windows hook (`win_hook.rs`) feeds normalized raw key events here:
//!   Ctrl+Space down  -> start recording (autorepeat ignored)
//!   Space up, or Ctrl up while held -> stop recording
//!   Esc while recording -> cancel (discard the take)
//! Space on its own (typing in another app) never starts anything.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RawKey {
    Space,
    Control,
    Escape,
    Other,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RawKeyEvent {
    pub key: RawKey,
    pub down: bool,
    /// Ctrl held at the moment of the event (modifier state from the hook).
    pub ctrl: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PttIntent {
    Start,
    Stop,
    Cancel,
}

#[derive(Default)]
pub struct PushToTalkMachine {
    ctrl_held: bool,
    space_held: bool,
    active: bool,
}

impl PushToTalkMachine {
    pub fn is_active(&self) -> bool {
        self.active
    }

    pub fn handle(&mut self, event: RawKeyEvent) -> Vec<PttIntent> {
        let mut intents = Vec::new();
        match event.key {
            RawKey::Control => {
                self.ctrl_held = event.down;
                // Releasing Ctrl while Space is still down ends the take:
                // the speaker let go of the chord.
                if !event.down && self.active && self.space_held {
                    self.active = false;
                    intents.push(PttIntent::Stop);
                }
            }
            RawKey::Escape => {
                if event.down && self.active {
                    self.active = false;
                    intents.push(PttIntent::Cancel);
                }
            }
            RawKey::Space => {
                if event.down {
                    // Autorepeat repeats "down" while Space is held;
                    // `active` guards against double-start. Pressing Ctrl
                    // *after* Space completes the chord on a repeat event.
                    self.space_held = true;
                    if !self.active && (event.ctrl || self.ctrl_held) {
                        self.active = true;
                        intents.push(PttIntent::Start);
                    }
                } else {
                    self.space_held = false;
                    if self.active {
                        self.active = false;
                        intents.push(PttIntent::Stop);
                    }
                }
            }
            RawKey::Other => {}
        }
        intents
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(key: RawKey, down: bool, ctrl: bool) -> RawKeyEvent {
        RawKeyEvent { key, down, ctrl }
    }
    fn down(key: RawKey, ctrl: bool) -> RawKeyEvent {
        ev(key, true, ctrl)
    }
    fn up(key: RawKey, ctrl: bool) -> RawKeyEvent {
        ev(key, false, ctrl)
    }

    #[test]
    fn starts_on_chord_down_and_stops_on_space_up() {
        let mut m = PushToTalkMachine::default();
        assert!(m.handle(down(RawKey::Control, true)).is_empty());
        assert_eq!(m.handle(down(RawKey::Space, true)), vec![PttIntent::Start]);
        assert!(m.is_active());
        assert_eq!(m.handle(up(RawKey::Space, true)), vec![PttIntent::Stop]);
        assert!(!m.is_active());
    }

    #[test]
    fn ignores_space_on_its_own() {
        let mut m = PushToTalkMachine::default();
        assert!(m.handle(down(RawKey::Space, false)).is_empty());
        assert!(m.handle(up(RawKey::Space, false)).is_empty());
    }

    #[test]
    fn autorepeat_does_not_double_start() {
        let mut m = PushToTalkMachine::default();
        m.handle(down(RawKey::Control, true));
        assert_eq!(m.handle(down(RawKey::Space, true)), vec![PttIntent::Start]);
        assert!(m.handle(down(RawKey::Space, true)).is_empty());
        assert_eq!(m.handle(up(RawKey::Space, true)), vec![PttIntent::Stop]);
    }

    #[test]
    fn ctrl_after_space_starts_via_autorepeat() {
        let mut m = PushToTalkMachine::default();
        assert!(m.handle(down(RawKey::Space, false)).is_empty());
        m.handle(down(RawKey::Control, true));
        assert_eq!(m.handle(down(RawKey::Space, true)), vec![PttIntent::Start]);
    }

    #[test]
    fn ctrl_release_while_space_held_stops() {
        let mut m = PushToTalkMachine::default();
        m.handle(down(RawKey::Control, true));
        m.handle(down(RawKey::Space, true));
        assert_eq!(m.handle(up(RawKey::Control, false)), vec![PttIntent::Stop]);
        assert!(m.handle(up(RawKey::Space, false)).is_empty());
    }

    #[test]
    fn escape_cancels_only_when_active() {
        let mut m = PushToTalkMachine::default();
        assert!(m.handle(down(RawKey::Escape, false)).is_empty());
        m.handle(down(RawKey::Control, true));
        m.handle(down(RawKey::Space, true));
        assert_eq!(m.handle(down(RawKey::Escape, true)), vec![PttIntent::Cancel]);
        assert!(m.handle(up(RawKey::Space, true)).is_empty());
    }
}
