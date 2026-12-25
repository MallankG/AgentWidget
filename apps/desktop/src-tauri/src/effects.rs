//! What a settings change does outside the settings file.

use aw_protocol::Settings;

/// The parts of the system that settings reach into. Small, so tests can stand in for it.
pub trait System {
    fn launch_at_login(&self, on: bool) -> Result<(), String>;
    fn hide_from_capture(&self, on: bool);
    /// Puts the pet window at the saved position, or in the corner without one.
    fn place_pets(&self, settings: &Settings);
}

/// Runs before saving, so a switch never says "on" when the system refused.
pub fn before_save(old: &Settings, new: &Settings, system: &dyn System) -> Result<(), String> {
    if old.launch_at_login != new.launch_at_login {
        system.launch_at_login(new.launch_at_login)?;
    }
    Ok(())
}

pub fn after_save(old: &Settings, new: &Settings, system: &dyn System) {
    if old.hide_from_capture != new.hide_from_capture {
        system.hide_from_capture(new.hide_from_capture);
    }
    if old.position.is_some() && new.position.is_none() {
        system.place_pets(new);
    }
}

pub fn at_start(settings: &Settings, system: &dyn System) {
    system.hide_from_capture(settings.hide_from_capture);
    // Also when already on: the app may have moved since. When off there is nothing to undo.
    if settings.launch_at_login {
        if let Err(e) = system.launch_at_login(true) {
            eprintln!("AgentWidget cannot open at login: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use aw_protocol::Point;
    use std::cell::RefCell;

    #[derive(Default)]
    struct Fake {
        calls: RefCell<Vec<String>>,
        refuses: bool,
    }

    impl System for Fake {
        fn launch_at_login(&self, on: bool) -> Result<(), String> {
            self.calls.borrow_mut().push(format!("login {on}"));
            (!self.refuses).then_some(()).ok_or("no".into())
        }
        fn hide_from_capture(&self, on: bool) {
            self.calls.borrow_mut().push(format!("hide {on}"));
        }
        fn place_pets(&self, settings: &Settings) {
            self.calls
                .borrow_mut()
                .push(format!("place {:?}", settings.position));
        }
    }

    fn calls(old: &Settings, new: &Settings) -> Vec<String> {
        let fake = Fake::default();
        before_save(old, new, &fake).unwrap();
        after_save(old, new, &fake);
        fake.calls.into_inner()
    }

    #[test]
    fn only_real_changes_reach_the_system() {
        let off = Settings {
            hide_from_capture: false,
            ..Settings::default()
        };
        assert!(calls(&off, &off).is_empty());
        let sound = Settings {
            sound: true,
            scale: 1.5,
            ..off.clone()
        };
        assert!(calls(&off, &sound).is_empty());
        let both = Settings {
            hide_from_capture: true,
            launch_at_login: true,
            ..off.clone()
        };
        assert_eq!(calls(&off, &both), ["login true", "hide true"]);
        assert_eq!(calls(&both, &off), ["login false", "hide false"]);
    }

    #[test]
    fn a_drag_does_not_move_the_window_again_but_a_reset_does() {
        let corner = Settings::default();
        let dragged = Settings {
            position: Some(Point { x: 1.0, y: 2.0 }),
            ..corner.clone()
        };
        assert!(calls(&corner, &dragged).is_empty());
        assert_eq!(calls(&dragged, &corner), ["place None"]);
    }

    #[test]
    fn a_refused_login_item_is_an_error() {
        let fake = Fake {
            refuses: true,
            ..Fake::default()
        };
        let on = Settings {
            launch_at_login: true,
            ..Settings::default()
        };
        assert!(before_save(&Settings::default(), &on, &fake).is_err());
        at_start(&on, &fake); // must not panic
    }

    #[test]
    fn start_applies_what_was_saved() {
        let fake = Fake::default();
        at_start(&Settings::default(), &fake);
        assert_eq!(fake.calls.into_inner(), ["hide true"]);
    }
}
