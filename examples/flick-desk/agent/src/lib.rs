//! One local child, one bounded stream. Only the worker touches process pipes.
mod worker;

use flick_desktop_runner::{Inbox, SendError};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, mpsc};
use std::thread::{self, JoinHandle};
use std::time::Duration;

pub const MAX_PROMPT: usize = 16 * 1024;
pub const CAPACITY: usize = 32;

#[derive(Clone)]
pub struct Provider {
    pub executable: PathBuf,
    pub project: PathBuf,
}

struct Job {
    key: String,
    cancelled: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
    events: mpsc::Receiver<Event>,
}

impl Drop for Job {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

enum Event {
    Output(String),
    Failed(String),
    Exit(i32),
}

pub struct Service {
    provider: Provider,
    job: Option<Job>,
    inbox: Option<Inbox>,
}

impl Service {
    pub fn new(provider: Provider, inbox: Option<Inbox>) -> Self {
        Self {
            provider,
            job: None,
            inbox,
        }
    }

    pub fn request(&mut self, operation: &str, body: &str) -> Result<String, String> {
        match operation {
            "start" => {
                let mut fields = body.splitn(3, '\t');
                let (Some(id), Some(serial), Some(prompt)) =
                    (fields.next(), fields.next(), fields.next())
                else {
                    return Err("invalid start message".into());
                };
                if id.is_empty() || serial.parse::<u64>().is_err() {
                    return Err("invalid session key".into());
                }
                Ok(self.start(format!("{id}\t{serial}"), prompt))
            }
            "poll" => Ok(self.poll()),
            "stop" => {
                if self.job.as_ref().is_some_and(|job| job.key == body) {
                    self.job = None;
                }
                Ok(String::new())
            }
            _ => Err("unknown session operation".into()),
        }
    }

    fn start(&mut self, key: String, prompt: &str) -> String {
        if self.job.is_some() {
            return format!("{key}\treject\tA session is already running");
        }
        if prompt.trim().is_empty() || prompt.len() > MAX_PROMPT {
            return format!("{key}\treject\tExpected a prompt of 1–16384 bytes");
        }
        if !self.provider.project.is_absolute() || !self.provider.project.is_dir() {
            return format!("{key}\treject\tSelect a project directory");
        }
        if !self.provider.executable.is_absolute() {
            return format!("{key}\treject\tSelect an absolute executable");
        }
        let (sender, events) = mpsc::sync_channel(CAPACITY);
        let cancelled = Arc::new(AtomicBool::new(false));
        let stop = cancelled.clone();
        let inbox = self.inbox.clone();
        let provider = self.provider.clone();
        let prompt = prompt.as_bytes().to_vec();
        let worker = thread::Builder::new()
            .name("desk-session".into())
            .spawn(move || {
                let emit = |mut event| {
                    while !stop.load(Ordering::Acquire) {
                        match sender.try_send(event) {
                            Ok(()) => break,
                            Err(mpsc::TrySendError::Full(value)) => event = value,
                            Err(mpsc::TrySendError::Disconnected(_)) => return false,
                        }
                        thread::sleep(Duration::from_millis(2));
                    }
                    if let Some(inbox) = &inbox {
                        while !stop.load(Ordering::Acquire) {
                            match inbox.poll() {
                                Ok(()) => return true,
                                Err(SendError::Full) => thread::sleep(Duration::from_millis(2)),
                                Err(_) => return false,
                            }
                        }
                    }
                    !stop.load(Ordering::Acquire)
                };
                let result = worker::run(provider, &prompt, &stop, &emit);
                emit(match result {
                    Ok(code) => Event::Exit(code),
                    Err(error) => Event::Failed(error.to_string()),
                });
            });
        match worker {
            Ok(worker) => {
                self.job = Some(Job {
                    key,
                    cancelled,
                    worker: Some(worker),
                    events,
                });
                String::new()
            }
            Err(error) => format!("{key}\tfail\t{error}"),
        }
    }

    fn poll(&mut self) -> String {
        let Some(job) = &self.job else {
            return String::new();
        };
        let status = match job.events.try_recv() {
            Ok(Event::Output(text)) => return format!("{}\toutput\t{text}", job.key),
            Ok(Event::Failed(reason)) => format!("fail\t{reason}"),
            Ok(Event::Exit(code)) => format!("exit\t{code}"),
            Err(mpsc::TryRecvError::Empty) => return String::new(),
            Err(mpsc::TryRecvError::Disconnected) => "fail\tWorker disconnected".into(),
        };
        let reply = format!("{}\t{status}", job.key);
        self.job = None;
        reply
    }
}
