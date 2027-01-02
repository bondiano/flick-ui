//! Headless adapter for inspecting a guest and replaying scripted input.
use flick_desktop_runner::{Input, Runner};
use std::sync::mpsc;
use std::time::Duration;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let usage = "usage: flick-desktop-runner IMAGE MODULE [BINDING:EVENT[:VALUE] ...]";
    let image = args.next().ok_or(usage)?;
    let module = args.next().ok_or(usage)?;
    let (wake, events) = mpsc::channel();
    let mut runner = Runner::launch(image, &module, move || {
        let _ = wake.send(());
    })?;
    loop {
        events.recv_timeout(Duration::from_secs(60))?;
        let Some(frame) = runner.try_frame() else {
            runner.close()?;
            return Err("guest exited before the expected frame".into());
        };
        for node in &frame.nodes {
            println!("{node:?}");
        }
        frame.accept();
        let Some(input) = args.next() else { break };
        let mut fields = input.splitn(3, ':');
        let event = Input {
            binding: fields.next().ok_or(usage)?.parse()?,
            event: fields.next().ok_or(usage)?.into(),
            value: fields.next().unwrap_or_default().into(),
        };
        runner
            .send(event)
            .map_err(|error| format!("{input}: {error:?}"))?;
    }
    let stats = runner.close()?;
    println!("{stats:?}");
    if stats.heap_slots != 0 || stats.live_nodes != 0 || stats.live_bindings != 0 {
        return Err("guest leaked resources".into());
    }
    Ok(())
}
