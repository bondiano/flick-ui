use crate::{Event, Provider};
use serde_json::Value;
use std::io::{self, Error, ErrorKind, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

const MAX_LINE: usize = 128 * 1024;
const MAX_STREAM: usize = 1024 * 1024;
const MAX_TEXT: usize = 64 * 1024;

// Only our worker owns these descriptors. Nonblocking I/O makes cancellation
// independent of both a silent child and a child that never reads its prompt.
fn nonblocking(pipe: &impl AsRawFd) -> io::Result<()> {
    let fd = pipe.as_raw_fd();
    // SAFETY: fd stays open for this call and F_GETFL takes no extra argument.
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    // SAFETY: F_SETFL takes one int, and the borrowed fd remains valid.
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(Error::last_os_error());
    }
    Ok(())
}

struct Session {
    child: Child,
    reaped: bool,
}

impl Drop for Session {
    fn drop(&mut self) {
        if self.reaped {
            return;
        }
        // Never try_wait here. Even an exited leader pins the process group ID
        // until wait, while descendants can keep the output pipe open.
        // SAFETY: process_group(0) created this group and its leader has not
        // been reaped. We cannot target the desktop or a reused group ID.
        unsafe { libc::killpg(self.child.id() as i32, libc::SIGKILL) };
        let _ = self.child.wait();
    }
}

#[derive(Default)]
struct Stream {
    pending: Vec<u8>,
    total: usize,
    text: usize,
}

impl Stream {
    fn push(&mut self, data: &[u8], emit: &impl Fn(Event) -> bool) -> io::Result<()> {
        self.total += data.len();
        if self.total > MAX_STREAM {
            return Err(Error::other("JSON stream exceeds 1 MiB"));
        }
        for &byte in data {
            if byte == b'\n' {
                self.line(emit)?;
                self.pending.clear();
            } else if self.pending.len() == MAX_LINE {
                return Err(Error::other("JSON line exceeds 128 KiB"));
            } else {
                self.pending.push(byte);
            }
        }
        Ok(())
    }

    fn line(&mut self, emit: &impl Fn(Event) -> bool) -> io::Result<()> {
        if self.pending.is_empty() {
            return Ok(());
        }
        let event: Value = serde_json::from_slice(&self.pending)?;
        match event["type"].as_str() {
            Some("item.completed") if event["item"]["type"] == "agent_message" => {
                let text = event["item"]["text"]
                    .as_str()
                    .ok_or_else(|| Error::other("Invalid agent message"))?;
                self.text += text.len();
                if self.text > MAX_TEXT {
                    return Err(Error::other("Agent output exceeds 64 KiB"));
                }
                if !emit(Event::Output(text.to_owned())) {
                    return Err(Error::other("Cancelled"));
                }
            }
            Some("turn.failed") => return Err(Error::other("Codex turn failed")),
            Some(_) => (),
            None => return Err(Error::other("Missing JSON event type")),
        }
        Ok(())
    }
}

pub(super) fn run(
    provider: Provider,
    prompt: &[u8],
    stop: &AtomicBool,
    emit: &impl Fn(Event) -> bool,
) -> io::Result<i32> {
    if stop.load(Ordering::Acquire) {
        return Err(Error::other("Cancelled"));
    }
    let mut session = Session {
        reaped: false,
        child: Command::new(provider.executable)
            .args([
                "exec",
                "--json",
                "--ephemeral",
                "--sandbox",
                "read-only",
                "--cd",
            ])
            .arg(&provider.project)
            .arg("-")
            .current_dir(&provider.project)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .process_group(0)
            .spawn()?,
    };
    let mut input = session.child.stdin.take();
    let mut output = session.child.stdout.take().unwrap();
    let mut errors = session.child.stderr.take().unwrap();
    nonblocking(input.as_ref().unwrap())?;
    nonblocking(&output)?;
    nonblocking(&errors)?;
    let mut stream = Stream::default();
    let mut buffer = [0; 8192];
    let mut written = 0;
    let mut eof = false;
    while !stop.load(Ordering::Acquire) {
        if let Some(stdin) = &mut input {
            match stdin.write(&prompt[written..]) {
                Ok(n) => written += n,
                Err(error) if error.kind() == ErrorKind::WouldBlock => (),
                Err(error) if error.kind() == ErrorKind::BrokenPipe => input = None,
                Err(error) => return Err(error),
            }
            if written == prompt.len() {
                input = None;
            }
        }
        // Drain stderr independently. Never retain or display project secrets
        // from diagnostics. Parse at most one chunk of each pipe per pass.
        let _ = errors.read(&mut buffer);
        match output.read(&mut buffer) {
            Ok(0) => eof = true,
            Ok(n) => stream.push(&buffer[..n], emit)?,
            Err(error) if error.kind() == ErrorKind::WouldBlock => (),
            Err(error) => return Err(error),
        }
        if eof && let Some(status) = session.child.try_wait()? {
            session.reaped = true;
            stream.line(emit)?;
            return Ok(status.code().unwrap_or(-1));
        }
        thread::sleep(Duration::from_millis(2));
    }
    Err(Error::other("Cancelled"))
}
