//! One outstanding Reorder at a time. Only a presented, mounted change advances
//! the driver. All presentations count towards the external GPU trace serial.
use super::{Source, Window, input, run};
use flick_desktop_runner::SendError;
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use zgui::prelude::*;
use zgui::render::FrameOutcome;
use zgui::runtime::{FrameProbe, WindowHandle};
use zgui::view::NodeId;

type Schedule = fn(Box<dyn FnOnce()>);
type DispatchTime = Rc<Cell<Option<Result<Instant, SendError>>>>;

pub fn profile_desk(
    image: String,
    frames: usize,
    schedule: Schedule,
) -> Result<(), Box<dyn std::error::Error>> {
    if !(1..=10_000).contains(&frames) {
        return Err("profile requires 1..=10000 frames".into());
    }
    let probe = Rc::new(Probe {
        frames,
        schedule,
        serial: Cell::new(0),
        session: RefCell::new(None),
        passed: Cell::new(false),
    });
    run(
        Source::Image(image, None),
        "Main".into(),
        None,
        Some(probe.clone()),
    )?;
    if !probe.passed.get() {
        return Err("Desk profile did not complete".into());
    }
    eprintln!("desk.done,{frames}");
    Ok(())
}

pub(super) struct Probe {
    frames: usize,
    schedule: Schedule,
    serial: Cell<usize>,
    session: RefCell<Option<Session>>,
    passed: Cell<bool>,
}

struct Session {
    desktop: WindowHandle,
    window: Window,
    root: NodeRef,
    receipt: RwSignal<Option<Instant>>,
    original: Vec<NodeId>,
    since: Instant,
    sent: DispatchTime,
    completed: usize,
}

impl Session {
    fn click(&mut self, schedule: Schedule) -> Result<(), &'static str> {
        let tree = self.window.tree.get_untracked();
        let event = tree
            .nodes
            .values()
            .find(|n| n.tag == "button" && tree.label(n.id) == "Reorder")
            .and_then(|n| input(n, "click", String::new()))
            .ok_or("missing Reorder binding")?;
        let inbox = self
            .window
            .inbox
            .try_get_value()
            .ok_or("closed Desk inbox")?;
        self.since = Instant::now();
        let sent = self.sent.clone();
        sent.set(None);
        schedule(Box::new(move || {
            let at = Instant::now();
            sent.set(Some(inbox.send(event).map(|()| at)));
        }));
        Ok(())
    }

    fn fail(&self, reason: &str) {
        eprintln!(
            "Desk profile failed after {} frames: {reason}",
            self.completed
        );
        self.desktop.close();
    }
}

impl Probe {
    pub(super) fn mount(
        self: Rc<Self>,
        window: Window,
        root: NodeRef,
        receipt: RwSignal<Option<Instant>>,
    ) {
        *self.session.borrow_mut() = Some(Session {
            desktop: use_window(),
            window,
            root,
            receipt,
            original: Vec::new(),
            since: Instant::now(),
            sent: Rc::new(Cell::new(None)),
            completed: 0,
        });
        // Only startup, the watchdog and draining callbacks use the timer.
        let mut visible_since = None;
        let timer = set_interval(Duration::from_millis(100), move || {
            let mut session = self.session.borrow_mut();
            let Some(s) = session.as_mut() else { return };
            let elapsed = s.since.elapsed();
            let status = s.window.status.get_untracked();
            if !status.is_empty() {
                s.fail(&status);
            } else if let Some(Err(reason)) = s.sent.get() {
                s.fail(&format!("Reorder input rejected: {reason:?}"));
            } else if elapsed > Duration::from_secs(30) {
                s.fail(match (s.original.is_empty(), s.sent.get()) {
                    (true, _) => "timeout waiting for the initial visible Desk frame",
                    (false, None) => "display clock stopped, keep the window on the active desktop",
                    (false, Some(_)) => "timeout waiting for the next visible Desk frame",
                });
            } else if s.completed == self.frames {
                if elapsed >= Duration::from_millis(500) {
                    self.passed.set(true);
                    s.desktop.close();
                }
            } else if s.original.is_empty()
                && s.desktop.presented().get_untracked()
                && root
                    .text_content()
                    .starts_with("Flick DeskAlphaBetaReorder")
            {
                if visible_since.get_or_insert_with(Instant::now).elapsed()
                    < Duration::from_millis(300)
                {
                    return;
                }
                s.original = root.focusables();
                if s.original.len() < 3 {
                    s.original.clear();
                    s.fail("missing native session buttons");
                } else if let Err(reason) = s.click(self.schedule) {
                    s.fail(reason);
                }
            }
        });
        on_cleanup_local(move || drop(timer));
    }
}

impl FrameProbe for Probe {
    fn frame_ended(&self, native: &zgui::runtime::Window) {
        let end = Instant::now();
        let epoch = SystemTime::now();
        let Some(report) = native.last_frame_report() else {
            return;
        };
        let FrameOutcome::Presented(stats) = report.outcome else {
            return;
        };
        let serial = self.serial.get() + 1;
        self.serial.set(serial);
        let mut session = self.session.borrow_mut();
        let Some(s) = session.as_mut() else { return };
        if s.original.is_empty() || s.completed == self.frames {
            return;
        }
        let Some(Ok(sent)) = s.sent.get() else { return };
        let Some(received) = s.receipt.get_untracked().filter(|t| *t >= sent) else {
            return;
        };
        let index = s.completed + 1;
        let mut expected = [s.original[0], s.original[1], s.original[2]];
        let prefix = if index % 2 == 1 {
            expected.swap(0, 1);
            "Flick DeskBetaAlphaReorder"
        } else {
            "Flick DeskAlphaBetaReorder"
        };
        if !s.root.text_content().starts_with(prefix) || !s.root.focusables().starts_with(&expected)
        {
            s.fail("unexpected native row order or changed keys");
            return;
        }
        let Ok(timestamp) = epoch.duration_since(UNIX_EPOCH) else {
            s.fail("invalid system clock");
            return;
        };
        eprintln!(
            "desk.cpu,{index},{serial},{},{},{},{},{},{},{},{}",
            timestamp.as_nanos(),
            (end - sent).as_nanos(),
            (received - sent).as_nanos(),
            report.elapsed.as_nanos(),
            report.paint_elapsed.as_nanos(),
            native.renderer().acquire_block().as_nanos(),
            stats.draw_calls,
            stats.damage_px
        );
        s.completed = index;
        if index == self.frames {
            s.since = end;
        } else if let Err(reason) = s.click(self.schedule) {
            s.fail(reason);
        }
    }
}
