#[cfg(target_os = "macos")]
mod display;

use desk_agent::{Provider, Service};
use std::path::PathBuf;
use std::process::Command;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let usage = "usage: flick-desk IMAGE [--profile N | --unpaced N | --live ABSOLUTE_CODEX_PATH PROJECT_DIRECTORY]";
    let mut args = std::env::args().skip(1);
    let image = args.next().ok_or(usage)?;
    if let Some(mode) = args.next() {
        if mode == "--profile" || mode == "--unpaced" {
            let frames = args
                .next()
                .ok_or(usage)?
                .parse::<usize>()
                .map_err(|_| usage)?;
            if args.next().is_some() {
                return Err(usage.into());
            }
            #[cfg(target_os = "macos")]
            if mode == "--profile" {
                let result = flick_zgui::profile_desk(image, frames, display::next);
                display::stop();
                return result;
            }
            eprintln!("desk.clock,unpaced,0");
            return flick_zgui::profile_desk(image, frames, |send| send());
        }
        if mode != "--live" {
            return Err(usage.into());
        }
        let executable = PathBuf::from(args.next().ok_or(usage)?);
        let project = PathBuf::from(args.next().ok_or(usage)?).canonicalize()?;
        if !executable.is_absolute() || !project.is_dir() || args.next().is_some() {
            return Err(usage.into());
        }
        eprintln!(
            "Live provider: {} in {}",
            executable.display(),
            project.display()
        );
        if !Command::new(&executable)
            .arg("--version")
            .status()?
            .success()
        {
            return Err("Cannot inspect Codex version".into());
        }
        flick_zgui::open_service(image, "Live".into(), move |inbox| {
            let mut agent = Service::new(
                Provider {
                    executable,
                    project,
                },
                Some(inbox),
            );
            Box::new(move |name, body| agent.request(&name, &body))
        })?;
    } else {
        flick_zgui::open(image, "Main".into())?;
    }
    Ok(())
}
