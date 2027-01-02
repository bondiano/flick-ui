mod support;

use desk_agent::Service;
use flick_desktop_runner::{Inbox, Input, Node, Runner};
use std::fs;
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};
use support::{Project, alive};

const IMAGE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../dist/library.fvm");
const TIMEOUT: Duration = Duration::from_secs(60);

struct Desk {
    runner: Runner,
    events: Receiver<()>,
    nodes: Vec<Node>,
}

impl Desk {
    fn launch(project: Option<&Project>) -> Self {
        let (wake, events) = mpsc::channel();
        let notify = move || {
            let _ = wake.send(());
        };
        let runner = if let Some(project) = project {
            let (send, receive) = mpsc::channel::<Inbox>();
            let provider = project.provider();
            let mut agent = None;
            let runner = Runner::launch_with(IMAGE, "Live", notify, move |name, body| {
                agent
                    .get_or_insert_with(|| {
                        Service::new(provider.clone(), Some(receive.recv().unwrap()))
                    })
                    .request(&name, &body)
            })
            .unwrap();
            send.send(runner.inbox()).unwrap();
            runner
        } else {
            Runner::launch(IMAGE, "Main", notify).unwrap()
        };
        let mut desk = Self {
            runner,
            events,
            nodes: Vec::new(),
        };
        desk.until(|desk| desk.has("Flick Desk"));
        desk
    }

    fn until(&mut self, ready: impl Fn(&Self) -> bool) {
        let start = Instant::now();
        while !ready(self) {
            assert!(start.elapsed() < TIMEOUT);
            self.events
                .recv_timeout(TIMEOUT)
                .unwrap_or_else(|_| panic!("stalled: {:?}", self.nodes));
            let Some(frame) = self.runner.try_frame() else {
                panic!("unexpected guest exit: {:?}", self.runner.close());
            };
            self.nodes = frame.nodes.clone();
            frame.accept();
        }
    }

    fn has(&self, text: &str) -> bool {
        self.nodes.iter().any(|node| node.text == text)
    }

    fn button(&self, label: &str) -> &Node {
        let id = self
            .nodes
            .iter()
            .find(|node| node.text == label)
            .unwrap()
            .parent;
        self.nodes.iter().find(|node| node.id == id).unwrap()
    }

    fn click(&self, label: &str) {
        let (event, binding) = self.button(label).events[0].clone();
        assert_eq!(event, "click");
        self.runner
            .send(Input {
                binding,
                event,
                value: String::new(),
            })
            .unwrap();
    }

    fn type_prompt(&mut self, value: &str) {
        let input = self.nodes.iter().find(|node| node.tag == "input").unwrap();
        let (event, binding) = input.events[0].clone();
        assert_eq!(event, "input");
        self.runner
            .send(Input {
                binding,
                event,
                value: value.into(),
            })
            .unwrap();
        self.until(|desk| desk.draft(value));
    }

    fn draft(&self, value: &str) -> bool {
        self.nodes
            .iter()
            .any(|node| node.tag == "input" && node.attrs.contains(&("value".into(), value.into())))
    }

    fn close(mut self) {
        let stats = self.runner.close().unwrap();
        assert_eq!(stats.finalizers, 1);
        assert_eq!(
            (stats.live_nodes, stats.live_bindings, stats.heap_slots),
            (0, 0, 0)
        );
        assert_eq!(self.runner.close().unwrap(), stats);
    }
}

#[test]
fn desktop_fixture_uses_the_vm_without_an_agent() {
    let mut desk = Desk::launch(None);
    let alpha = desk.button("Alpha").id;
    desk.type_prompt("draft");
    desk.click("Beta");
    desk.until(|desk| desk.has("Beta · transcript"));
    assert!(desk.draft(""));
    desk.click("Reorder");
    desk.until(|desk| {
        desk.nodes.iter().position(|node| node.text == "Beta")
            < desk.nodes.iter().position(|node| node.text == "Alpha")
    });
    desk.click("Alpha");
    desk.until(|desk| desk.draft("draft"));
    assert_eq!(desk.button("Alpha").id, alpha);
    desk.click("Send");
    desk.until(|desk| desk.has("> draft\nEcho: draft\n"));
    desk.close();
}

#[test]
fn desktop_stream_survives_view_switch() {
    let project = Project::new();
    let mut desk = Desk::launch(Some(&project));
    desk.type_prompt("hello");
    assert!(!project.0.join("child").exists());
    desk.click("Send");
    desk.until(|desk| desk.has("> hello\nfirst\n"));
    let pid = project.pid();
    desk.click("Beta");
    desk.until(|desk| desk.has("Beta · transcript"));
    assert!(alive(pid));
    fs::write(project.0.join("continue"), "").unwrap();
    desk.click("Alpha");
    desk.until(|desk| {
        desk.has("Alpha · transcript") && desk.has("> hello\nfirst\nsecond\tline\nПривет\n")
    });
    assert!(!alive(pid));
    desk.close();
}

#[test]
fn desktop_stop_and_close_reap_the_child() {
    for (mode, stop) in [("silent", true), ("stderr", false)] {
        let project = Project::new();
        let mut desk = Desk::launch(Some(&project));
        desk.type_prompt(mode);
        desk.click("Send");
        desk.until(|desk| desk.has("Alpha · running"));
        let pid = project.pid();
        if stop {
            desk.click("Stop");
            desk.until(|desk| desk.has("Alpha · transcript"));
            desk.click("Beta");
            desk.until(|desk| desk.has("Beta · transcript"));
            assert!(!alive(pid));
        }
        desk.close();
        assert!(!alive(pid));
    }
}

#[test]
fn switching_sessions_revokes_edits_and_actions_queued_before_ack() {
    let mut desk = Desk::launch(None);
    let alpha = desk.nodes.iter().find(|node| node.tag == "input").unwrap();
    let stale = Input {
        binding: alpha.events[0].1,
        event: "input".into(),
        value: "private to Alpha".into(),
    };

    desk.click("Beta");
    desk.events.recv_timeout(TIMEOUT).unwrap();
    let frame = desk.runner.try_frame().unwrap();
    assert!(
        frame
            .nodes
            .iter()
            .any(|node| node.text == "Beta · transcript")
    );
    // The renderer still displays Alpha until this frame is accepted.
    desk.runner.send(stale.clone()).unwrap();
    for label in ["Send", "Stop", "Close session", "Alpha · transcript"] {
        desk.click(label);
    }
    assert_eq!(frame.pending_edit(stale.binding), Some(stale.value.clone()));
    desk.nodes = frame.nodes.clone();
    frame.accept();
    assert_eq!(
        desk.runner.send(stale),
        Err(flick_desktop_runner::SendError::Revoked)
    );

    // The first acknowledged action after switching must be our barrier.
    desk.click("Reorder");
    desk.events.recv_timeout(TIMEOUT).unwrap();
    let reordered = desk.runner.try_frame().unwrap();
    desk.nodes = reordered.nodes.clone();
    reordered.accept();
    let labels: Vec<_> = desk
        .nodes
        .iter()
        .filter(|node| node.tag == "text")
        .map(|node| node.text.as_str())
        .collect();
    assert_eq!(
        labels,
        [
            "Flick Desk",
            "Beta",
            "Alpha",
            "Reorder",
            "Close session",
            "Beta · transcript",
            "",
            "Send",
            "Stop"
        ]
    );
    assert!(desk.draft(""));
    desk.close();
}
