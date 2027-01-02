mod support;

use desk_agent::{MAX_PROMPT, Service};
use std::fs;
use std::time::{Duration, Instant};
use support::{Project, alive};

fn next(service: &mut Service) -> String {
    let start = Instant::now();
    loop {
        let event = service.request("poll", "").unwrap();
        if !event.is_empty() {
            return event;
        }
        assert!(start.elapsed() < Duration::from_secs(30), "no stream event");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn streams_in_order_without_shell_or_waiting_for_exit() {
    let project = Project::new();
    let mut service = Service::new(project.provider(), None);
    let prompt = "hello\tworld\n$(echo hello) --help";
    assert_eq!(
        service
            .request("start", &format!("A\t1\t{prompt}"))
            .unwrap(),
        ""
    );
    assert_eq!(next(&mut service), "A\t1\toutput\tfirst");
    let pid = project.pid();
    assert!(alive(pid));
    assert_eq!(
        fs::read_to_string(project.0.join("prompt")).unwrap(),
        prompt
    );
    assert!(
        service
            .request("start", "B\t1\twork")
            .unwrap()
            .starts_with("B\t1\treject\t")
    );
    service.request("stop", "A\t0").unwrap();
    fs::write(project.0.join("continue"), "").unwrap();
    assert_eq!(next(&mut service), "A\t1\toutput\tsecond\tline\nПривет");
    assert_eq!(next(&mut service), "A\t1\texit\t0");
    assert!(!alive(pid));
}

#[test]
fn stop_and_close_join_under_backpressure() {
    for mode in ["silent", "stderr", "flood"] {
        for stop in [true, false] {
            let project = Project::new();
            let mut service = Service::new(project.provider(), None);
            service.request("start", &format!("A\t1\t{mode}")).unwrap();
            let pid = project.pid();
            std::thread::sleep(Duration::from_millis(100));
            assert!(alive(pid));
            let started = Instant::now();
            if stop {
                service.request("stop", "A\t1").unwrap();
                service.request("stop", "A\t1").unwrap();
                assert_eq!(service.request("poll", "").unwrap(), "");
                assert!(!alive(pid));
            }
            drop(service);
            assert!(!alive(pid));
            assert!(started.elapsed() < Duration::from_secs(3));
        }
    }
}

#[test]
fn failures_are_typed_and_bounded() {
    let project = Project::new();
    let mut service = Service::new(project.provider(), None);
    for prompt in [String::new(), "a".repeat(MAX_PROMPT + 1)] {
        assert!(
            service
                .request("start", &format!("A\t1\t{prompt}"))
                .unwrap()
                .starts_with("A\t1\treject\t")
        );
    }
    for (prompt, expected) in [
        ("fail", "exit\t17"),
        ("long", "fail\tJSON line"),
        ("large", "fail\tAgent output"),
    ] {
        service
            .request("start", &format!("A\t1\t{prompt}"))
            .unwrap();
        assert!(next(&mut service).starts_with(&format!("A\t1\t{expected}")));
    }
    let mut missing = project.provider();
    missing.executable = project.0.join("does not exist");
    let mut service = Service::new(missing, None);
    service.request("start", "A\t1\tprompt").unwrap();
    assert!(next(&mut service).starts_with("A\t1\tfail\t"));
}

#[test]
fn cancellation_kills_pipe_holders_after_the_group_leader_exits() {
    for stop in [true, false] {
        let project = Project::new();
        let mut service = Service::new(project.provider(), None);
        service.request("start", "A\t1\tfork").unwrap();
        assert_eq!(next(&mut service), "A\t1\toutput\tholding stdout");
        let lock = fs::File::options()
            .read(true)
            .write(true)
            .open(project.0.join("descendant.lock"))
            .unwrap();
        // An orphan may remain a zombie until init reaps it. A released file
        // lock proves it has exited even when kill(pid, 0) still succeeds.
        assert!(matches!(lock.try_lock(), Err(fs::TryLockError::WouldBlock)));
        if stop {
            service.request("stop", "A\t1").unwrap();
        } else {
            drop(service);
        }
        let start = Instant::now();
        while let Err(error) = lock.try_lock() {
            assert!(matches!(error, fs::TryLockError::WouldBlock));
            assert!(
                start.elapsed() < Duration::from_secs(3),
                "pipe holder survived cancellation"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(!alive(project.pid()));
    }
}
