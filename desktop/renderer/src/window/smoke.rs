//! Explicit native smoke mode. Inspect the mounted zgui document, then send
//! through the same bounded inbox used by native listeners. No OS keystrokes.
use super::{Window, attr};
use std::cell::Cell;
use std::rc::Rc;
use std::time::{Duration, Instant};
use zgui::prelude::*;

pub(super) type ResultFlag = Rc<Cell<bool>>;

pub(super) fn check(
    module: &str,
    window: Window,
    root: NodeRef,
    passed: ResultFlag,
    document: bool,
) {
    let name = module.to_owned();
    let desktop = use_window();
    let started = Instant::now();
    let mut step = 0;
    let mut original = Vec::new();
    let mut cleared_at = 0;
    let focus = focused_node();
    let timer = set_interval(Duration::from_millis(150), move || {
        let text = root.text_content();
        let controls = root.focusables();
        if started.elapsed() > Duration::from_secs(30) || !window.status.get_untracked().is_empty()
        {
            eprintln!("{name} did not reach step {step}. Document {text:?}, controls {controls:?}");
            desktop.close();
            return;
        }
        if !desktop.presented().get_untracked() || controls.is_empty() {
            return;
        }
        let tree = window.tree.get_untracked();
        let click = |caption: &str| {
            if let Some(node) = tree
                .nodes
                .values()
                .find(|n| n.tag == "button" && tree.label(n.id) == caption)
            {
                window.emit(node.id, "click", String::new());
                true
            } else {
                false
            }
        };
        let success = match (name.as_str(), step) {
            ("Counter", 0) if text.contains('0') && click("+1") => {
                step += 1;
                false
            }
            ("Counter", 1) => text.starts_with('1') && controls.len() == 1,
            ("Editors", 0) if controls.len() == 4 => {
                original = controls;
                root.focus_move(FocusMove::Last);
                step += 1;
                false
            }
            ("Editors", 1) if focus.get_untracked() == Some(original[3]) => {
                if let Some(field) = tree
                    .nodes
                    .values()
                    .find(|n| attr(n, "aria-label") == Some("B"))
                {
                    window.emit(field.id, "input", "日本語".into());
                    step += 1;
                }
                false
            }
            ("Editors", 2) if text.contains("日本語") && click("Reverse") => {
                step += 1;
                false
            }
            ("Editors", 3) => {
                controls == [original[0], original[1], original[3], original[2]]
                    && focus.get_untracked() == Some(original[3])
                    && text.contains("日本語")
            }
            ("Triangle", 0) if window.submissions.unwrap().get_value().count > 0 => {
                let clear = tree
                    .nodes
                    .values()
                    .find(|n| n.tag == "button" && tree.label(n.id) == "Clear")
                    .unwrap();
                let event = crate::input(clear, "click", String::new()).unwrap();
                let inbox = window.inbox.get_value();
                // Deliver after the initial frame while there is no pointer input.
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(75));
                    let _ = inbox.send(event);
                });
                step += 1;
                false
            }
            ("Triangle", 1) => {
                let witness = window.submissions.unwrap().get_value();
                if witness.cleared && witness.count >= 2 {
                    cleared_at = witness.count;
                    step += 1;
                }
                false
            }
            ("Triangle", 2) => {
                let witness = window.submissions.unwrap().get_value();
                assert!(text.contains("Clear") && witness.cleared);
                assert_eq!(witness.count, cleared_at, "idle scene redrew");
                let panel = witness.panel.expect("missing surface reference");
                let rect = panel.window_bounds().expect("unbound surface");
                let point = [
                    (rect.origin.x.0 + rect.size.width.0 * 0.25) / panel.scale(),
                    (rect.origin.y.0 + rect.size.height.0 * 0.5) / panel.scale(),
                ];
                let node = tree
                    .nodes
                    .values()
                    .find(|node| crate::surface_node(node))
                    .unwrap();
                let event = crate::surface::pointer(panel, node, point).expect("missed surface");
                assert_eq!(event.value, "250 500");
                window.send(event);
                step += 1;
                false
            }
            ("Triangle", 3) => {
                let witness = window.submissions.unwrap().get_value();
                !witness.cleared && witness.count == cleared_at + 1
            }
            ("Main", _) => {
                text.contains("Flick Desk") && text.contains("Send") && controls.len() >= 4
            }
            ("Flick Desk", _) => {
                let Some(field) = tree
                    .nodes
                    .values()
                    .find(|node| node.tag == "input" && attr(node, "aria-label") == Some("Prompt"))
                else {
                    return;
                };
                let draft = attr(field, "value").unwrap_or_default();
                let alpha = text.contains("Alpha · transcript");
                let beta = text.contains("Beta · transcript");
                match step {
                    0 if alpha && draft.is_empty() => {
                        window.emit(field.id, "input", "First".into());
                    }
                    1 if alpha && draft == "First" && click("Beta") => {}
                    2 if beta && draft.is_empty() => {
                        window.emit(field.id, "input", "Second".into());
                    }
                    3 if beta && draft == "Second" && controls.len() >= 2 && click("Reorder") => {
                        original = controls;
                    }
                    4 if beta
                        && draft == "Second"
                        && controls.starts_with(&[original[1], original[0]])
                        && click("Alpha") => {}
                    5 if alpha && draft == "First" && click("Send") => {}
                    6 if alpha
                        && draft.is_empty()
                        && text.matches("Echo: First").count() == 1
                        && click("Beta") => {}
                    7 if beta && draft == "Second" && !text.contains("Echo: First") => {}
                    _ => return,
                }
                step += 1;
                step == 8
            }
            _ => false,
        };
        if success {
            if document {
                eprintln!("{name} presented, scenario passed");
            } else {
                println!("{name} presented, scenario passed");
            }
            passed.set(true);
            desktop.close();
        }
    });
    on_cleanup_local(move || drop(timer));
}
