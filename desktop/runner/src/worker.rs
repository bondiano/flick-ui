use crate::{Error, Input, Mailbox, Node, Service};
use flick_vm::embed::{
    CallOutcome, EmbedStepOutcome, EmbedValue as V, EmbeddedVm, HostCallOutcome,
};
use flick_vm::sandbox::SandboxConfig;
use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;
use std::sync::{Arc, mpsc};

const FRAME: &str = "List { id : Int; parent : Int; tag : String; text : String; attrs : List (String, String); events : List (String, Int) } ->{IO} Bool";

fn decode_node(value: &V) -> Option<Node> {
    let fields = value.as_record()?;
    let attrs = fields
        .get("attrs")?
        .as_list()?
        .iter()
        .map(|value| {
            let [V::String(key), V::String(value)] = value.as_tuple()? else {
                return None;
            };
            Some((key.clone(), value.clone()))
        })
        .collect::<Option<_>>()?;
    let events = fields
        .get("events")?
        .as_list()?
        .iter()
        .map(|value| {
            let [V::String(event), V::Int(id)] = value.as_tuple()? else {
                return None;
            };
            Some((event.clone(), *id))
        })
        .collect::<Option<_>>()?;
    Some(Node {
        id: fields.get("id")?.as_int()?,
        parent: fields.get("parent")?.as_int()?,
        tag: fields.get("tag")?.as_str()?.to_owned(),
        text: fields.get("text")?.as_str()?.to_owned(),
        attrs,
        events,
    })
}

enum Request {
    Commit(Vec<Node>),
    Receive,
}

fn prepare(
    vm: &mut EmbeddedVm,
    image: &Path,
    module: &str,
    mailbox: Arc<Mailbox>,
    request: Rc<RefCell<Option<Request>>>,
    service: Option<Service>,
) -> Result<(), flick_vm::embed::EmbedError> {
    if let Some(mut service) = service {
        vm.register_host_fn(
            "host:desktop",
            "request",
            "(String, String) ->{IO} String",
            move |_, args| {
                let [V::Tuple(values)] = args else {
                    return Err("expected request".into());
                };
                let [V::String(name), V::String(payload)] = values.as_slice() else {
                    return Err("invalid request".into());
                };
                let reply = service(name.clone(), payload.clone())?;
                Ok(HostCallOutcome::Ready(V::String(reply)))
            },
        )?;
    }
    let frame = request.clone();
    vm.register_host_fn("host:desktop", "commit", FRAME, move |ctx, args| {
        let [V::List(values)] = args else {
            return Err("expected a frame".into());
        };
        let nodes = values
            .iter()
            .map(decode_node)
            .collect::<Option<Vec<_>>>()
            .ok_or("invalid desktop node")?;
        frame.replace(Some(Request::Commit(nodes)));
        Ok(HostCallOutcome::Suspend(ctx.next_task_id()))
    })?;
    vm.register_host_fn(
        "host:desktop",
        "receive",
        "Unit ->{IO} (Int, String, String)",
        move |ctx, _| {
            request.replace(Some(Request::Receive));
            Ok(HostCallOutcome::Suspend(ctx.next_task_id()))
        },
    )?;
    vm.register_host_fn(
        "host:desktop",
        "released",
        "(Int, Int) ->{IO} Unit",
        move |_, args| {
            let [V::Tuple(values)] = args else {
                return Err("expected release report".into());
            };
            let [V::Int(nodes), V::Int(bindings)] = values.as_slice() else {
                return Err("invalid release report".into());
            };
            mailbox.record(|stats| {
                stats.finalizers += 1;
                stats.live_nodes = *nodes;
                stats.live_bindings = *bindings;
            });
            Ok(HostCallOutcome::Ready(V::Unit))
        },
    )?;
    vm.load_image_file(image)?;
    let main = vm.lookup_export(module, "main")?;
    vm.start_call(&main, &[V::Unit])?;
    Ok(())
}

fn execute(
    vm: &mut EmbeddedVm,
    mailbox: &Arc<Mailbox>,
    wake: &dyn Fn(),
    request: &RefCell<Option<Request>>,
) -> Result<(), Error> {
    let fault = |e: flick_vm::embed::EmbedError| Error::Guest(e.to_string());
    let mut closing_steps = 0;
    loop {
        // Cooperative close gives the guest a chance to release its root,
        // even while a commit is waiting. Bound non-cooperating guest work.
        if mailbox.closed() {
            closing_steps += 1;
            if closing_steps > 128 {
                return Err(Error::Shutdown("guest did not stop".into()));
            }
        }
        mailbox.record(|stats| stats.steps += 1);
        match vm.step(32_768).map_err(fault)? {
            EmbedStepOutcome::Yielded { .. } => (),
            EmbedStepOutcome::Completed(CallOutcome::Returned(V::Unit)) => return Ok(()),
            EmbedStepOutcome::Completed(other) => return Err(Error::Guest(format!("{other:?}"))),
            EmbedStepOutcome::Idle {
                pending_host_tasks, ..
            } => {
                let [task] = pending_host_tasks.as_slice() else {
                    return Err(Error::Guest("expected exactly one desktop waiter".into()));
                };
                let response = match request.take() {
                    Some(Request::Commit(nodes)) => {
                        let offered = mailbox.offer(nodes);
                        if offered {
                            wake();
                        }
                        V::Bool(offered && mailbox.wait_for_commit())
                    }
                    Some(Request::Receive) => {
                        let input = mailbox.wait_for_input().unwrap_or(Input {
                            binding: -1,
                            event: String::new(),
                            value: String::new(),
                        });
                        V::Tuple(vec![
                            V::Int(input.binding),
                            V::String(input.event),
                            V::String(input.value),
                        ])
                    }
                    None => return Err(Error::Guest("unknown desktop waiter".into())),
                };
                vm.wake_host_task(*task, &response).map_err(fault)?;
            }
        }
    }
}

pub(crate) fn run(
    image: &Path,
    module: &str,
    mailbox: &Arc<Mailbox>,
    wake: &dyn Fn(),
    ready: mpsc::SyncSender<()>,
    service: Option<Service>,
) -> Result<(), Error> {
    let mut vm = EmbeddedVm::new(SandboxConfig::untrusted());
    let request = Rc::new(RefCell::new(None));
    let outcome = match prepare(
        &mut vm,
        image,
        module,
        mailbox.clone(),
        request.clone(),
        service,
    ) {
        Err(err) => Err(Error::Launch(err.to_string())),
        Ok(()) => {
            ready.send(()).map_err(|_| Error::Worker)?;
            execute(&mut vm, mailbox, wake, &request)
        }
    };
    vm.shutdown()
        .map_err(|error| Error::Shutdown(error.to_string()))?;
    mailbox.record(|stats| stats.heap_slots = vm.heap_inventory().total);
    if let Some(error) = mailbox.failure() {
        return Err(error);
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use flick_vm::embed::EmbedError;

    #[test]
    fn incompatible_provider_fails_during_loading() {
        let mut vm = EmbeddedVm::new(SandboxConfig::untrusted());
        vm.register_host_fn("host:desktop", "receive", "Unit ->{IO} Unit", |_, _| {
            panic!("must not invoke an incompatible provider")
        })
        .unwrap();
        let image = concat!(env!("CARGO_MANIFEST_DIR"), "/examples/dist/library.fvm");
        let error = vm.load_image_file(image).unwrap_err();
        assert!(
            matches!(error, EmbedError::SignatureMismatch { binding, .. } if binding.contains("receive"))
        );
        vm.shutdown().unwrap();
    }
}
