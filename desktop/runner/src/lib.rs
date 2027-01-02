//! Single-owner VM session. Window objects stay on the calling thread.
#![forbid(unsafe_code)]
mod document;
mod mailbox;
mod worker;

use mailbox::Mailbox;
pub use mailbox::{CAPACITY, Frame, Inbox, SendError};
use std::path::Path;
use std::sync::{Arc, mpsc};
use std::thread::{self, JoinHandle};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Input {
    pub binding: i32,
    pub event: String,
    pub value: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Node {
    pub id: i32,
    pub parent: i32,
    pub tag: String,
    pub text: String,
    pub attrs: Vec<(String, String)>,
    pub events: Vec<(String, i32)>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    Launch(String),
    Attach(String),
    Commit(String),
    Guest(String),
    Shutdown(String),
    Worker,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}

impl std::error::Error for Error {}

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stats {
    pub steps: usize,
    pub commits: usize,
    pub parked: bool,
    pub finalizers: usize,
    pub live_nodes: i32,
    pub live_bindings: i32,
    pub heap_slots: usize,
}

type Service = Box<dyn FnMut(String, String) -> Result<String, String> + Send>;

pub struct Runner {
    inbox: Inbox,
    task: Option<JoinHandle<Result<(), Error>>>,
    result: Result<(), Error>,
}

impl Runner {
    /// Link and validate on a dedicated thread before reporting success.
    /// The wake function schedules work on the window thread, never runs it.
    pub fn launch(
        image: impl AsRef<Path>,
        module: &str,
        wake: impl Fn() + Send + Sync + 'static,
    ) -> Result<Self, Error> {
        Self::start(image.as_ref(), module, wake, None)
    }

    /// The service runs on the VM thread. Return promptly and use Inbox::poll
    /// to notify the guest of any asynchronous completion.
    pub fn launch_with(
        image: impl AsRef<Path>,
        module: &str,
        wake: impl Fn() + Send + Sync + 'static,
        service: impl FnMut(String, String) -> Result<String, String> + Send + 'static,
    ) -> Result<Self, Error> {
        Self::start(image.as_ref(), module, wake, Some(Box::new(service)))
    }

    fn start(
        image: &Path,
        module: &str,
        wake: impl Fn() + Send + Sync + 'static,
        service: Option<Service>,
    ) -> Result<Self, Error> {
        let image = image.to_owned();
        let module = module.to_owned();
        let mailbox = Arc::new(Mailbox::default());
        let inbox = Inbox(mailbox.clone());
        let (ready, launched) = mpsc::sync_channel(1);
        let task = thread::Builder::new()
            .name("flick-desktop".into())
            .stack_size(8 * 1024 * 1024)
            .spawn(move || {
                let outcome = worker::run(&image, &module, &mailbox, &wake, ready, service);
                mailbox.close();
                wake();
                outcome
            })
            .map_err(|error| Error::Launch(error.to_string()))?;
        if launched.recv().is_err() {
            return Err(task
                .join()
                .map_err(|_| Error::Worker)?
                .err()
                .unwrap_or(Error::Worker));
        }
        Ok(Self {
            inbox,
            task: Some(task),
            result: Ok(()),
        })
    }

    pub fn inbox(&self) -> Inbox {
        self.inbox.clone()
    }

    pub fn send(&self, event: Input) -> Result<(), SendError> {
        self.inbox.send(event)
    }

    pub fn poll(&self) -> Result<(), SendError> {
        self.inbox.poll()
    }

    pub fn try_frame(&self) -> Option<Frame> {
        self.inbox.0.take()
    }

    pub fn is_closed(&self) -> bool {
        self.inbox.0.closed()
    }

    pub fn stats(&self) -> Stats {
        self.inbox.0.stats()
    }

    pub fn close(&mut self) -> Result<Stats, Error> {
        self.inbox.0.close();
        if let Some(task) = self.task.take() {
            self.result = task.join().unwrap_or(Err(Error::Worker));
        }
        self.result.clone().map(|_| self.stats())
    }
}

impl Drop for Runner {
    fn drop(&mut self) {
        let _ = self.close();
    }
}
