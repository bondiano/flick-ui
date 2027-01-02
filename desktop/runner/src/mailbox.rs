use crate::{Error, Input, Node, Stats};
use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, Condvar, Mutex};

/// A full queue rejects the newest event. The caller chooses how to report it.
pub const CAPACITY: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SendError {
    Closed,
    Revoked,
    Full,
}

#[derive(Default)]
struct State {
    closed: bool,
    queue: VecDeque<Input>,
    active: HashSet<(i32, String)>,
    pending: Option<Vec<Node>>,
    accepted: Option<Vec<Node>>,
    // Only the renderer process has an IPC request pending. Use the same
    // condition variable so that window close interrupts every kind of wait.
    request: Option<Result<Vec<u8>, String>>,
    failure: Option<Error>,
    stats: Stats,
}

impl State {
    fn close(&mut self) {
        self.closed = true;
        self.pending = None;
        self.accepted = None;
        self.request = None;
        self.queue.clear();
        self.active.clear();
    }
}

#[derive(Default)]
pub(crate) struct Mailbox {
    state: Mutex<State>,
    ready: Condvar,
}

/// Cloning an inbox does not extend the guest lifetime. The owner revokes all
/// outstanding emitters before joining the VM worker.
#[derive(Clone)]
pub struct Inbox(pub(crate) Arc<Mailbox>);

impl Inbox {
    pub fn send(&self, input: Input) -> Result<(), SendError> {
        self.enqueue(input, false)
    }

    pub fn poll(&self) -> Result<(), SendError> {
        self.enqueue(
            Input {
                binding: -2,
                event: String::new(),
                value: String::new(),
            },
            true,
        )
    }

    fn enqueue(&self, input: Input, poll: bool) -> Result<(), SendError> {
        let mut state = self.0.state.lock().unwrap();
        if state.closed {
            return Err(SendError::Closed);
        }
        if !poll && !state.active.contains(&(input.binding, input.event.clone())) {
            return Err(SendError::Revoked);
        }
        if state.queue.len() == CAPACITY {
            return Err(SendError::Full);
        }
        state.queue.push_back(input);
        self.0.ready.notify_one();
        Ok(())
    }
}

/// A guest has at most one outstanding commit. Dropping its receipt without
/// resolving it must not strand the VM on an unanswerable host call.
pub struct Frame {
    pub nodes: Vec<Node>,
    receipt: Option<Arc<Mailbox>>,
}

impl Frame {
    /// An older frame must not overwrite more recent typing in a native
    /// control. The worker cannot dequeue another event until this receipt
    /// has been answered. Keep the queue ordered and the guest frame intact.
    pub fn pending_edit(&self, binding: i32) -> Option<String> {
        let state = self.receipt.as_ref()?.state.lock().unwrap();
        state
            .queue
            .iter()
            .rev()
            .find(|event| event.binding == binding && event.event == "input")
            .map(|event| event.value.clone())
    }

    pub fn accept(mut self) {
        let bindings: HashSet<_> = self
            .nodes
            .iter()
            .flat_map(|node| node.events.iter().map(|(name, id)| (*id, name.clone())))
            .collect();
        let mailbox = self.receipt.take().unwrap();
        let mut state = mailbox.state.lock().unwrap();
        if !state.closed {
            state.queue.retain(|input| {
                input.binding == -2 || bindings.contains(&(input.binding, input.event.clone()))
            });
            state.active = bindings;
            // Return the copied preorder to the VM worker as the base for a
            // subsequent move. Never retain a rejected or pending projection.
            state.accepted = Some(std::mem::take(&mut self.nodes));
            state.stats.commits += 1;
            mailbox.ready.notify_one();
        }
    }

    pub fn reject(mut self, reason: String) {
        self.reject_inner(reason);
    }

    fn reject_inner(&mut self, reason: String) {
        if let Some(mailbox) = self.receipt.take() {
            let mut state = mailbox.state.lock().unwrap();
            if !state.closed {
                state.failure = Some(if state.stats.commits == 0 {
                    Error::Attach(reason)
                } else {
                    Error::Commit(reason)
                });
                state.close();
                mailbox.ready.notify_one();
            }
        }
    }
}

impl Drop for Frame {
    fn drop(&mut self) {
        if self.receipt.is_some() {
            self.reject_inner("renderer dropped the frame".into());
        }
    }
}

impl Mailbox {
    pub(crate) fn request(&self, request: Result<Vec<u8>, String>) -> bool {
        let mut state = self.state.lock().unwrap();
        if state.closed {
            return false;
        }
        let valid = state.request.is_none();
        state.request = Some(if valid {
            request
        } else {
            Err("overlapping desktop requests".into())
        });
        self.ready.notify_one();
        valid
    }

    pub(crate) fn wait_for_request(&self) -> Option<Result<Vec<u8>, String>> {
        let state = self.state.lock().unwrap();
        let mut state = self
            .ready
            .wait_while(state, |s| s.request.is_none() && !s.closed)
            .unwrap();
        state.request.take()
    }

    pub(crate) fn offer(&self, nodes: Vec<Node>) -> bool {
        let mut state = self.state.lock().unwrap();
        if state.closed {
            return false;
        }
        state.pending = Some(nodes);
        state.accepted = None;
        true
    }

    pub(crate) fn take(self: &Arc<Self>) -> Option<Frame> {
        self.state
            .lock()
            .unwrap()
            .pending
            .take()
            .map(|nodes| Frame {
                nodes,
                receipt: Some(self.clone()),
            })
    }

    pub(crate) fn wait_for_commit(&self) -> bool {
        let state = self.state.lock().unwrap();
        let state = self
            .ready
            .wait_while(state, |s| s.accepted.is_none() && !s.closed)
            .unwrap();
        !state.closed
    }

    pub(crate) fn take_accepted(&self) -> Option<Vec<Node>> {
        self.state.lock().unwrap().accepted.take()
    }

    pub(crate) fn wait_for_input(&self) -> Option<Input> {
        let mut state = self.state.lock().unwrap();
        state.stats.parked = true;
        let mut state = self
            .ready
            .wait_while(state, |s| s.queue.is_empty() && !s.closed)
            .unwrap();
        state.stats.parked = false;
        state.queue.pop_front()
    }

    pub(crate) fn closed(&self) -> bool {
        self.state.lock().unwrap().closed
    }

    pub(crate) fn close(&self) {
        self.state.lock().unwrap().close();
        self.ready.notify_all();
    }

    pub(crate) fn failure(&self) -> Option<Error> {
        self.state.lock().unwrap().failure.clone()
    }

    pub(crate) fn record(&self, update: impl FnOnce(&mut Stats)) {
        update(&mut self.state.lock().unwrap().stats);
    }

    pub(crate) fn stats(&self) -> Stats {
        self.state.lock().unwrap().stats
    }
}
