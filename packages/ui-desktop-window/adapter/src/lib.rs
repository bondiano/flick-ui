//! One outstanding receipt or input per document. No native handle or
//! VM reference crosses the component boundary.
#![forbid(unsafe_code)]
use flick_plugin::vm_guest::{CallOutcome, Descriptor, Function, Plugin, PollOutcome, Value};
use flick_plugin::vm_guest_host::{host_document as document, host_tasks as tasks};
use std::cell::Cell;

struct Adapter;
#[derive(Clone, Copy)]
struct Request {
    owner: i32,
    key: u64,
    commit: bool,
}

thread_local! {
    static PENDING: Cell<Option<(u64, Request)>> = const { Cell::new(None) };
}

impl Request {
    fn next(self) -> Result<CallOutcome<'static>, String> {
        loop {
            let seen = tasks::key_version(self.key);
            if let Some(reply) = document::poll(self.owner)? {
                return Ok(CallOutcome::Ready(if self.commit {
                    Value::Bool(reply == b"+")
                } else {
                    Value::Bytes(reply.into())
                }));
            }
            // A reply between poll and park advances the version. In that
            // case there is no task to wait on and we must inspect it again.
            if let Some(id) = tasks::park_on_key(self.key, seen, None) {
                PENDING.set(Some((id, self)));
                return Ok(CallOutcome::Suspend(id));
            }
        }
    }
}

impl Plugin for Adapter {
    fn describe() -> Descriptor {
        Descriptor {
            id: "ui_window".into(),
            version: env!("CARGO_PKG_VERSION").into(),
            intrinsics: vec![],
            host_functions: [
                ("open", "String -> Int"),
                ("commit", "Int -> Bytes -> Bool"),
                ("receive", "Int -> Bytes"),
                ("close", "Int -> Bool"),
            ]
            .into_iter()
            .map(|(name, signature)| Function {
                name: name.into(),
                signature: signature.into(),
            })
            .collect(),
            passes: vec![],
        }
    }

    fn invoke_intrinsic(name: &str, _: Vec<Value<'_>>) -> Result<Value<'static>, String> {
        Err(format!("unknown intrinsic {name}"))
    }

    fn invoke_host_function_async(
        name: &str,
        args: Vec<Value<'_>>,
    ) -> Result<CallOutcome<'static>, String> {
        match (name, args.as_slice()) {
            ("open", [Value::String(title)]) if PENDING.get().is_none() => {
                Ok(CallOutcome::Ready(Value::Int(document::open(title)?)))
            }
            ("close", [Value::Int(owner)]) => {
                Ok(CallOutcome::Ready(Value::Bool(document::close(*owner))))
            }
            ("commit", [Value::Int(owner), Value::Bytes(batch)]) => Request {
                owner: *owner,
                key: document::commit(*owner, batch)?,
                commit: true,
            }
            .next(),
            ("receive", [Value::Int(owner)]) => Request {
                owner: *owner,
                key: document::receive(*owner)?,
                commit: false,
            }
            .next(),
            _ => Err(format!("invalid desktop operation {name}")),
        }
    }

    fn poll_task(task: u64) -> Result<PollOutcome<'static>, String> {
        let (_, request) = PENDING
            .get()
            .filter(|(id, _)| *id == task)
            .ok_or("stale desktop task")?;
        PENDING.set(None);
        match request.next()? {
            CallOutcome::Ready(value) => Ok(PollOutcome::Ready(value)),
            CallOutcome::Suspend(next) => Ok(PollOutcome::Pending(next)),
        }
    }

    fn cancel_task(task: u64) {
        if let Some((_, request)) = PENDING.get().filter(|(id, _)| *id == task) {
            PENDING.set(None);
            tasks::cancel_key_task(task);
            document::close(request.owner);
        }
    }
}

flick_plugin::export_vm_desktop_plugin!(Adapter);
