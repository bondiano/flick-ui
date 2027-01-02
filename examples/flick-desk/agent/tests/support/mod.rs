use desk_agent::Provider;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

pub struct Project(pub PathBuf);

impl Project {
    pub fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "desk fixture {} {}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Self(path.canonicalize().unwrap())
    }

    pub fn provider(&self) -> Provider {
        Provider {
            executable: PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/provider.py"),
            project: self.0.clone(),
        }
    }

    pub fn pid(&self) -> i32 {
        let start = Instant::now();
        loop {
            if let Some(pid) = fs::read_to_string(self.0.join("child"))
                .ok()
                .and_then(|s| s.parse().ok())
            {
                return pid;
            }
            assert!(
                start.elapsed() < Duration::from_secs(30),
                "child never opened project"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

pub fn alive(pid: i32) -> bool {
    // SAFETY: signal zero checks existence and sends no signal.
    unsafe { libc::kill(pid, 0) == 0 }
}
