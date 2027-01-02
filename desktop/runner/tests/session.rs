use flick_desktop_runner::{CAPACITY, Error, Frame, Input, Runner, SendError};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};

const IMAGE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/examples/dist/library.fvm");
const TIMEOUT: Duration = Duration::from_secs(60);

fn launch(module: &str) -> (Runner, Receiver<()>) {
    let (wake, events) = mpsc::channel();
    let runner = Runner::launch(IMAGE, module, move || {
        let _ = wake.send(());
    })
    .expect("build desktop/runner/examples before cargo test");
    (runner, events)
}

fn next(runner: &mut Runner, events: &Receiver<()>) -> Frame {
    events.recv_timeout(TIMEOUT).expect("renderer wake");
    runner
        .try_frame()
        .unwrap_or_else(|| panic!("unexpected guest exit: {:?}", runner.close()))
}

fn click(binding: i32) -> Input {
    Input {
        binding,
        event: "click".into(),
        value: String::new(),
    }
}

fn assert_closed(runner: &Runner) {
    let stats = runner.stats();
    assert_eq!(stats.finalizers, 1);
    assert_eq!(
        (stats.live_nodes, stats.live_bindings, stats.heap_slots),
        (0, 0, 0)
    );
    assert!(runner.is_closed());
    assert!(runner.try_frame().is_none());
    assert_eq!(runner.send(click(0)), Err(SendError::Closed));
}

#[test]
fn suspended_guest_keeps_the_same_nodes_and_releases_the_root() {
    let (mut runner, events) = launch("Counter");
    let inbox = runner.inbox();
    let initial = next(&mut runner, &events);
    assert_eq!(inbox.send(click(0)), Err(SendError::Revoked));
    assert_eq!(initial.nodes.len(), 4);
    assert_eq!(initial.nodes[1].text, "0");
    assert_eq!(initial.nodes[3].text, "+1");
    assert_eq!(initial.nodes[2].events, [("click".to_owned(), 0)]);
    let mut before = initial.nodes.clone();
    initial.accept();
    let deadline = Instant::now() + TIMEOUT;
    while !runner.stats().parked {
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(1));
    }
    let idle = runner.stats().steps;
    assert!(matches!(
        events.recv_timeout(Duration::from_millis(25)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ));
    assert_eq!(runner.stats().steps, idle);
    assert_eq!(inbox.send(click(1)), Err(SendError::Revoked));
    for _ in 0..3 {
        inbox.send(click(0)).unwrap();
    }
    for value in ["1", "2", "3"] {
        let frame = next(&mut runner, &events);
        before[1].text = value.into();
        assert_eq!(frame.nodes, before);
        frame.accept();
    }
    let stats = runner.close().unwrap();
    assert_eq!(stats.commits, 4);
    assert_eq!(runner.close().unwrap(), stats);
    assert_closed(&runner);
    assert_eq!(inbox.send(click(0)), Err(SendError::Closed));
}

#[test]
fn out_of_band_close_wakes_the_guest_even_with_full_input_and_pending_commit() {
    let (mut runner, events) = launch("Counter");
    next(&mut runner, &events).accept();
    runner.send(click(0)).unwrap();
    let held = next(&mut runner, &events);
    for _ in 0..CAPACITY {
        runner.send(click(0)).unwrap();
    }
    assert_eq!(runner.send(click(0)), Err(SendError::Full));
    assert_eq!(runner.close().unwrap().commits, 1);
    held.accept();
    assert_closed(&runner);
}

#[test]
fn rejected_attach_and_update_both_finalize_once() {
    for mounted in [false, true] {
        let (mut runner, events) = launch("Counter");
        if mounted {
            next(&mut runner, &events).accept();
            runner.send(click(0)).unwrap();
        }
        next(&mut runner, &events).reject("window unavailable".into());
        let error = runner.close().unwrap_err();
        assert_eq!(
            error,
            if mounted {
                Error::Commit("window unavailable".into())
            } else {
                Error::Attach("window unavailable".into())
            }
        );
        assert_closed(&runner);
    }
}

#[test]
fn missing_host_binding_fails_before_main() {
    let result = Runner::launch(IMAGE, "Missing", || {});
    assert!(matches!(result, Err(Error::Launch(message)) if message.contains("unavailable")));
}

#[test]
fn keyed_fields_keep_identity_and_revoke_old_input() {
    let (mut runner, events) = launch("Editors");
    let inputs = |frame: &Frame| {
        frame
            .nodes
            .iter()
            .filter(|n| n.tag == "input")
            .cloned()
            .collect::<Vec<_>>()
    };
    let first = next(&mut runner, &events);
    let controls = inputs(&first);
    assert_eq!(controls.len(), 2);
    let b = controls[1].events[0].1;
    let edit = Input {
        binding: b,
        event: "input".into(),
        value: "山田".into(),
    };
    first.accept();
    runner.send(edit.clone()).unwrap();
    runner.send(click(0)).unwrap();
    let update = next(&mut runner, &events);
    let mut edited = inputs(&update);
    assert_eq!(edited[1].id, controls[1].id);
    assert!(edited[1].attrs.contains(&("value".into(), "山田".into())));
    update.accept();
    let reversed = next(&mut runner, &events);
    edited.reverse();
    assert_eq!(inputs(&reversed), edited);
    reversed.accept();
    runner.send(click(1)).unwrap();
    let removed = next(&mut runner, &events);
    assert_eq!(inputs(&removed), [controls[0].clone()]);
    removed.accept();
    assert_eq!(runner.send(edit.clone()), Err(SendError::Revoked));
    runner.send(click(1)).unwrap();
    let restored = next(&mut runner, &events);
    let rows = inputs(&restored);
    assert_ne!(rows[0].id, controls[1].id);
    assert_ne!(rows[0].events[0].1, b);
    restored.accept();
    assert_eq!(runner.send(edit), Err(SendError::Revoked));
    runner.close().unwrap();
    assert_closed(&runner);
}

#[test]
fn abandoning_a_frame_closes_the_worker() {
    let (mut runner, events) = launch("Counter");
    drop(next(&mut runner, &events));
    assert!(matches!(runner.close(), Err(Error::Attach(_))));
    assert_closed(&runner);
}

#[test]
fn service_poll_waits_for_commit_and_preserves_input_order() {
    let (wake, events) = mpsc::channel();
    let (notify, requests) = mpsc::channel();
    let mut runner = Runner::launch_with(
        IMAGE,
        "Service",
        move || {
            let _ = wake.send(());
        },
        move |name, payload| {
            notify.send((name, payload)).unwrap();
            Ok("response".into())
        },
    )
    .unwrap();
    let initial = next(&mut runner, &events);
    assert_eq!(initial.nodes[0].text, "idle");
    runner.inbox().poll().unwrap();
    assert!(matches!(
        requests.try_recv(),
        Err(mpsc::TryRecvError::Empty)
    ));
    initial.accept();
    let working = next(&mut runner, &events);
    assert_eq!(requests.try_recv().unwrap(), ("read".into(), "next".into()));
    assert_eq!(working.nodes[0].text, "working");
    assert!(matches!(
        requests.try_recv(),
        Err(mpsc::TryRecvError::Empty)
    ));
    working.accept();
    let response = next(&mut runner, &events);
    assert_eq!(
        requests.try_recv().unwrap(),
        ("echo".into(), "response".into())
    );
    assert_eq!(response.nodes[0].text, "response");
    response.accept();
    runner.close().unwrap();
    assert_closed(&runner);
    assert_eq!(runner.poll(), Err(SendError::Closed));
}

#[test]
fn rapid_typing_cannot_be_rolled_back_by_an_older_frame() {
    let (mut runner, events) = launch("Editors");
    let first = next(&mut runner, &events);
    let field = first.nodes.iter().find(|node| node.tag == "input").unwrap();
    let binding = field.events[0].1;
    first.accept();
    for value in ["あ", "あい", "あいう"] {
        runner
            .send(Input {
                binding,
                event: "input".into(),
                value: value.into(),
            })
            .unwrap();
    }
    for value in ["あ", "あい", "あいう"] {
        let frame = next(&mut runner, &events);
        let field = frame.nodes.iter().find(|node| node.tag == "input").unwrap();
        assert!(field.attrs.contains(&("value".into(), value.into())));
        assert_eq!(
            frame.pending_edit(binding).as_deref(),
            (value != "あいう").then_some("あいう")
        );
        frame.accept();
    }
    runner.close().unwrap();
}
