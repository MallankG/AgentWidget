//! Where the pet window goes and whether it takes the mouse. Pure functions only.
//!
//! "Desktop units" are physical pixels on Windows and Linux, and points on macOS, where
//! physical positions do not line up between screens of different density.

use aw_protocol::{Point, Rect};
use std::time::Duration;

/// Size of the pet window in CSS pixels.
pub const WIDTH: f64 = 420.0;
pub const HEIGHT: f64 = 640.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Screen {
    /// The part not covered by the taskbar, Dock or menu bar. Desktop units.
    pub area: Rect,
    /// Desktop units per CSS pixel.
    pub scale: f64,
}

impl Screen {
    fn window(&self, at: Point) -> Rect {
        Rect {
            x: at.x,
            y: at.y,
            width: WIDTH * self.scale,
            height: HEIGHT * self.scale,
        }
    }

    /// The nearest place where the whole window fits. On a screen that is too small, the
    /// bottom right corner wins, because that is where the pets are.
    fn clamp(&self, at: Point) -> Point {
        let window = self.window(at);
        let fit = |value: f64, start: f64, room: f64, size: f64| {
            let last = start + room - size;
            value.clamp(start.min(last), last)
        };
        Point {
            x: fit(at.x, self.area.x, self.area.width, window.width),
            y: fit(at.y, self.area.y, self.area.height, window.height),
        }
    }
}

/// Where to put the pet window. `screens` starts with the primary one; None if it is empty.
pub fn place(saved: Option<Point>, screens: &[Screen]) -> Option<Point> {
    let primary = screens.first()?;
    let Some(at) = saved.filter(|p| p.x.is_finite() && p.y.is_finite()) else {
        return Some(primary.clamp(Point {
            x: f64::MAX,
            y: f64::MAX,
        }));
    };
    Some(nearest(at, screens)?.clamp(at))
}

/// What the pet window covers at this position.
pub fn window_at(at: Point, screens: &[Screen]) -> Option<Rect> {
    Some(nearest(at, screens)?.window(at))
}

/// The screen with most of the window, or else the closest one.
fn nearest(at: Point, screens: &[Screen]) -> Option<&Screen> {
    screens
        .iter()
        .max_by(|a, b| closeness(a, at).total_cmp(&closeness(b, at)))
}

/// Shared area, or for screens without any, minus the squared distance.
fn closeness(screen: &Screen, at: Point) -> f64 {
    let (window, area) = (screen.window(at), screen.area);
    let across = (window.x + window.width).min(area.x + area.width) - window.x.max(area.x);
    let down = (window.y + window.height).min(area.y + area.height) - window.y.max(area.y);
    if across > 0.0 && down > 0.0 {
        across * down
    } else {
        -(across.min(0.0).powi(2) + down.min(0.0).powi(2))
    }
}

/// What the window looks like at one moment.
#[derive(Debug, Clone, Copy)]
pub struct Moment<'a> {
    /// None if the system would not tell.
    pub cursor: Option<Point>,
    /// Top left corner of the window's content. Same units as `cursor`.
    pub origin: Point,
    /// Those units per CSS pixel.
    pub scale: f64,
    /// Parts of the page that take clicks, in CSS pixels.
    pub regions: &'a [Rect],
    pub button_down: bool,
    pub typing: bool,
    pub dragging: bool,
    /// The current state: clicks go to whatever is behind.
    pub through: bool,
    /// The mouse has not moved for a while.
    pub still: bool,
}

impl Moment<'_> {
    /// The cursor in CSS pixels, relative to the window.
    fn local(&self) -> Option<Point> {
        let cursor = self.cursor?;
        let at = Point {
            x: (cursor.x - self.origin.x) / self.scale,
            y: (cursor.y - self.origin.y) / self.scale,
        };
        (at.x.is_finite() && at.y.is_finite()).then_some(at)
    }

    /// Whether clicks should go through from now on.
    pub fn click_through(&self) -> bool {
        if self.typing || self.dragging {
            return false;
        }
        if self.regions.is_empty() {
            return true;
        }
        // Without a position, blocking a few clicks is better than an Allow button that is dead.
        let Some(at) = self.local() else {
            return false;
        };
        // A press belongs to whoever got it, until it is let go.
        if self.button_down {
            return self.through;
        }
        !self.regions.iter().any(|r| contains(r, at))
    }

    /// When to look again. None if nothing can change until the page or the user does something.
    pub fn next_look(&self) -> Option<Duration> {
        const NEAR: f64 = 250.0;
        if self.dragging {
            return Some(Duration::from_millis(33));
        }
        if self.regions.is_empty() || self.typing {
            return None;
        }
        let around = Rect {
            x: -NEAR,
            y: -NEAR,
            width: WIDTH + 2.0 * NEAR,
            height: HEIGHT + 2.0 * NEAR,
        };
        let near = self.local().is_some_and(|at| contains(&around, at));
        Some(Duration::from_millis(match (near, self.still) {
            (true, false) => 33,
            (false, true) => 250,
            _ => 120,
        }))
    }
}

pub fn contains(rect: &Rect, at: Point) -> bool {
    at.x >= rect.x && at.y >= rect.y && at.x < rect.x + rect.width && at.y < rect.y + rect.height
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    fn point(x: f64, y: f64) -> Point {
        Point { x, y }
    }

    fn screen(x: f64, y: f64, width: f64, height: f64, scale: f64) -> Screen {
        Screen {
            area: rect(x, y, width, height),
            scale,
        }
    }

    #[test]
    fn starts_bottom_right_of_the_primary_work_area() {
        let screens = [
            screen(0.0, 30.0, 1920.0, 1000.0, 1.0),
            screen(1920.0, 0.0, 1920.0, 1080.0, 1.0),
        ];
        assert_eq!(place(None, &screens), Some(point(1500.0, 390.0)));
        let dense = [screen(0.0, 0.0, 3840.0, 2080.0, 2.0)];
        assert_eq!(place(None, &dense), Some(point(3000.0, 800.0)));
        assert_eq!(place(None, &[]), None);
    }

    #[test]
    fn a_good_position_is_kept() {
        let screens = [
            screen(0.0, 0.0, 1920.0, 1040.0, 1.0),
            // Left of and above the primary screen.
            screen(-2560.0, -400.0, 2560.0, 1440.0, 1.5),
        ];
        for at in [point(10.0, 20.0), point(-2000.0, -300.0)] {
            assert_eq!(place(Some(at), &screens), Some(at));
        }
    }

    #[test]
    fn comes_back_when_a_screen_is_gone() {
        let screens = [screen(0.0, 0.0, 1920.0, 1040.0, 1.0)];
        for (saved, expected) in [
            (point(3000.0, 200.0), point(1500.0, 200.0)),
            (point(-900.0, -900.0), point(0.0, 0.0)),
            (point(1700.0, 900.0), point(1500.0, 400.0)),
        ] {
            assert_eq!(place(Some(saved), &screens), Some(expected));
        }
    }

    #[test]
    fn picks_the_screen_with_most_of_the_window_or_the_nearest() {
        let screens = [
            screen(0.0, 0.0, 1000.0, 1000.0, 1.0),
            screen(1000.0, 0.0, 1000.0, 1000.0, 1.0),
        ];
        assert_eq!(
            place(Some(point(900.0, 0.0)), &screens),
            Some(point(1000.0, 0.0))
        );
        assert_eq!(
            place(Some(point(700.0, 0.0)), &screens),
            Some(point(580.0, 0.0))
        );
        assert_eq!(
            place(Some(point(5000.0, 100.0)), &screens),
            Some(point(1580.0, 100.0))
        );
    }

    #[test]
    fn small_screens_show_the_pets_and_bad_numbers_are_ignored() {
        let small = [screen(0.0, 0.0, 400.0, 600.0, 1.0)];
        assert_eq!(place(None, &small), Some(point(-20.0, -40.0)));
        assert_eq!(
            place(Some(point(50.0, 50.0)), &small),
            Some(point(-20.0, -40.0))
        );
        let screens = [screen(0.0, 0.0, 1920.0, 1040.0, 1.0)];
        assert_eq!(
            place(Some(point(f64::NAN, 1.0)), &screens),
            place(None, &screens)
        );
    }

    const PET: Rect = Rect {
        x: 300.0,
        y: 500.0,
        width: 100.0,
        height: 120.0,
    };

    fn moment(cursor: Option<Point>) -> Moment<'static> {
        const REGIONS: &[Rect] = &[PET];
        Moment {
            cursor,
            origin: point(1000.0, 100.0),
            scale: 1.0,
            regions: REGIONS,
            button_down: false,
            typing: false,
            dragging: false,
            through: true,
            still: false,
        }
    }

    #[test]
    fn only_the_regions_take_clicks() {
        for (x, y, through) in [
            (1350.0, 650.0, false),
            (1300.0, 600.0, false),
            (1400.0, 650.0, true), // right and bottom edges are outside
            (1350.0, 720.0, true),
            (1100.0, 200.0, true),
            (0.0, 0.0, true),
        ] {
            assert_eq!(
                moment(Some(point(x, y))).click_through(),
                through,
                "{x} {y}"
            );
        }
    }

    #[test]
    fn density_is_taken_into_account() {
        let at = |x, y| {
            Moment {
                scale: 1.5,
                ..moment(Some(point(x, y)))
            }
            .click_through()
        };
        // CSS 350, 550
        assert!(!at(1525.0, 925.0));
        assert!(at(1350.0, 650.0));
    }

    #[test]
    fn unknown_position_stays_clickable() {
        assert!(!moment(None).click_through());
        let broken = Moment {
            scale: 0.0,
            ..moment(Some(point(1000.0, 100.0)))
        };
        assert!(!broken.click_through());
    }

    #[test]
    fn nothing_shown_never_blocks_the_desktop() {
        for cursor in [None, Some(point(1350.0, 650.0))] {
            let empty = Moment {
                regions: &[],
                ..moment(cursor)
            };
            assert!(empty.click_through());
            assert_eq!(empty.next_look(), None);
        }
    }

    #[test]
    fn typing_and_dragging_keep_the_window() {
        let away = moment(Some(point(0.0, 0.0)));
        assert!(!Moment {
            typing: true,
            ..away
        }
        .click_through());
        assert!(!Moment {
            dragging: true,
            ..away
        }
        .click_through());
    }

    #[test]
    fn a_press_does_not_change_hands() {
        let on_pet = moment(Some(point(1350.0, 650.0)));
        let away = moment(Some(point(1100.0, 200.0)));
        for through in [true, false] {
            for at in [on_pet, away] {
                let pressed = Moment {
                    button_down: true,
                    through,
                    ..at
                };
                assert_eq!(pressed.click_through(), through);
            }
        }
    }

    #[test]
    fn looks_less_often_when_far_away_or_still() {
        let look = |x, still| {
            let there = moment(Some(point(x, 100.0)));
            Moment { still, ..there }.next_look().unwrap()
        };
        assert!(look(900.0, false) < Duration::from_millis(40));
        assert!(look(900.0, false) < look(0.0, false));
        assert!(look(0.0, false) < look(0.0, true));
        // Nobody can move onto a button and press it faster than this.
        assert!(look(900.0, true) < Duration::from_millis(150));
    }
}
