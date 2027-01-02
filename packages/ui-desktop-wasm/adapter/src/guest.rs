use crate::host::{Host, Offer};
use flick_plugin::vm_guest::{CallOutcome, Descriptor, Function, Plugin, PollOutcome, Value};
use flick_plugin::vm_guest_host::{host_input, host_tasks, host_window};
use std::cell::RefCell;

struct Adapter;
#[derive(Default)]
struct Session {
    host: Host,
    key: Option<u64>,
    waiter: Option<(u64, i32)>,
    parks: u32,
    polls: u32,
    cancelled: u32,
}

thread_local! {
    static SESSION: RefCell<Session> = RefCell::default();
}

impl Session {
    fn notify(&self) {
        if let Some(key) = self.key
            && self.waiter.is_some()
        {
            host_tasks::wake_key(key);
        }
    }

    fn next(&mut self, owner: i32) -> Result<CallOutcome<'static>, String> {
        if self.waiter.is_some() {
            return Err("only one input consumer may wait on the attachment".into());
        }
        let key = *self.key.get_or_insert_with(host_tasks::alloc_key);
        // Observe the wake generation before inspecting the queue. The VM
        // rejects a stale registration, so we never lose a concurrent close.
        let seen = host_tasks::key_version(key);
        if let Some(bytes) = self.host.take(owner) {
            return Ok(CallOutcome::Ready(Value::Bytes(bytes.into())));
        }
        let task =
            host_tasks::park_on_key(key, seen, None).ok_or("no VM wake task for desktop input")?;
        self.waiter = Some((task, owner));
        self.parks += 1;
        Ok(CallOutcome::Suspend(task))
    }

    fn invoke(&mut self, name: &str, args: &[Value<'_>]) -> Result<CallOutcome<'static>, String> {
        let value = match (name, args) {
            ("open_attachment", [Value::Unit]) => Value::Int(self.host.open()),
            ("close_attachment", [Value::Int(owner)]) => {
                let changed = self.host.close(*owner);
                if changed {
                    self.notify();
                }
                Value::Bool(changed)
            }
            ("commit", [Value::Int(owner), Value::Bytes(bytes)]) => {
                if cfg!(feature = "trap-fixture") {
                    core::arch::wasm32::unreachable();
                }
                let committed = self.host.commit(*owner, bytes);
                if !committed {
                    self.notify();
                }
                Value::Bool(committed)
            }
            ("offer", [Value::Bytes(bytes)]) => {
                let status = self.host.offer(bytes);
                if status == Offer::Accepted {
                    self.notify();
                }
                Value::Int(status as i32)
            }
            ("receive", [Value::Int(owner)]) => return self.next(*owner),
            ("rendered", [Value::Int(owner)]) => Value::String(self.host.rendered(*owner)),
            ("stats", [Value::Unit]) => Value::String(format!(
                "{} waiters={} parks={} polls={} cancelled={}",
                self.host.stats(),
                u8::from(self.waiter.is_some()),
                self.parks,
                self.polls,
                self.cancelled
            )),
            // The desktop WIT can inspect a VM window when one exists. It
            // cannot create it or attach a zgui document in this release.
            ("window_status", [Value::Unit]) => Value::String(match host_window::active_window() {
                Some(id) => format!(
                    "window={id} input-version={}",
                    host_input::input_version(id)
                ),
                None => "none".into(),
            }),
            _ => return Err(format!("invalid desktop call: {name}")),
        };
        Ok(CallOutcome::Ready(value))
    }
}

impl Plugin for Adapter {
    fn describe() -> Descriptor {
        let signatures = [
            ("open_attachment", "Unit -> Int"),
            ("close_attachment", "Int -> Bool"),
            ("commit", "Int -> Bytes -> Bool"),
            ("offer", "Bytes -> Int"),
            ("receive", "Int -> Bytes"),
            ("rendered", "Int -> String"),
            ("stats", "Unit -> String"),
            ("window_status", "Unit -> String"),
        ];
        Descriptor {
            id: "ui_desktop".into(),
            version: env!("CARGO_PKG_VERSION").into(),
            intrinsics: vec![],
            host_functions: signatures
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
        SESSION.with_borrow_mut(|s| s.invoke(name, &args))
    }

    fn poll_task(task: u64) -> Result<PollOutcome<'static>, String> {
        SESSION.with_borrow_mut(|s| {
            let Some((id, owner)) = s.waiter else {
                return Err("unknown input task".into());
            };
            if task != id {
                return Err("stale input task".into());
            }
            s.waiter = None;
            s.polls += 1;
            match s.next(owner)? {
                CallOutcome::Ready(value) => Ok(PollOutcome::Ready(value)),
                CallOutcome::Suspend(next) => Ok(PollOutcome::Pending(next)),
            }
        })
    }

    fn cancel_task(task: u64) {
        SESSION.with_borrow_mut(|s| {
            if s.waiter.is_some_and(|(id, _)| id == task) {
                s.waiter = None;
                s.cancelled += 1;
                host_tasks::cancel_key_task(task);
            }
        });
    }
}
flick_plugin::export_vm_desktop_plugin!(Adapter);
