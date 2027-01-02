//! Renderer end of a stock VM document. The VM owns the program and sends
//! one request at a time. Only copied node data and input cross these pipes.
use crate::{Error, Inbox, Mailbox, Node, Runner};
use std::io::{self, Read, Write};
use std::sync::Arc;
use std::thread;

const MAX_FRAME: usize = 1 << 20;
const MAX_INPUT: usize = 16 << 10;

impl Runner {
    /// Start a dedicated renderer subprocess's stdin/stdout endpoint. No
    /// image is loaded here. The VM owns the other ends of both pipes.
    pub fn document(owner: i32, wake: impl Fn() + Send + Sync + 'static) -> Result<Self, Error> {
        if owner <= 0 {
            return Err(Error::Launch("invalid document handle".into()));
        }
        let mailbox = Arc::new(Mailbox::default());
        let inbox = Inbox(mailbox.clone());
        let task = thread::Builder::new()
            .name("flick-document".into())
            .spawn(move || {
                let reader = mailbox.clone();
                // EOF must wake even a worker parked for user input. The
                // process owns stdin: never join a blocking stdin read when
                // the user closes the window before the VM closes its pipe.
                let outcome = thread::Builder::new()
                    .name("flick-document-stdin".into())
                    .spawn(move || read_requests(io::stdin().lock(), &reader))
                    .map_err(|e| Error::Launch(e.to_string()))
                    .and_then(|_| serve(owner, &mailbox, &wake, io::stdout()));
                mailbox.close();
                wake();
                outcome
            })
            .map_err(|e| Error::Launch(e.to_string()))?;
        Ok(Self {
            inbox,
            task: Some(task),
            result: Ok(()),
        })
    }
}

fn read_requests(mut input: impl Read, mailbox: &Mailbox) {
    loop {
        let mut size = [0; 4];
        match input.read_exact(&mut size[..1]) {
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => {
                mailbox.close();
                return;
            }
            Err(e) => {
                mailbox.request(Err(e.to_string()));
                return;
            }
            Ok(()) => {}
        }
        let request = read_payload(&mut input, size);
        let failed = request.is_err();
        if !mailbox.request(request) || failed {
            return;
        }
    }
}

fn read_payload(input: &mut impl Read, mut size: [u8; 4]) -> Result<Vec<u8>, String> {
    input
        .read_exact(&mut size[1..])
        .map_err(|e| e.to_string())?;
    let len = u32::from_le_bytes(size) as usize;
    if len > MAX_FRAME {
        return Err("desktop frame exceeds 1 MiB".into());
    }
    let mut payload = vec![0; len];
    input.read_exact(&mut payload).map_err(|e| e.to_string())?;
    Ok(payload)
}

fn serve(
    owner: i32,
    mailbox: &Mailbox,
    wake: &dyn Fn(),
    mut output: impl Write,
) -> Result<(), Error> {
    while let Some(request) = mailbox.wait_for_request() {
        let result = request.and_then(|bytes| respond(owner, mailbox, wake, &bytes));
        let error;
        let reply = match &result {
            Ok(bytes) => bytes.as_slice(),
            Err(reason) => {
                error = format!("-{}", &reason[..reason.floor_char_boundary(MAX_INPUT - 1)]);
                error.as_bytes()
            }
        };
        output
            .write_all(&(reply.len() as u32).to_le_bytes())
            .and_then(|()| output.write_all(reply))
            .and_then(|()| output.flush())
            .map_err(|e| Error::Guest(e.to_string()))?;
        result.map_err(Error::Guest)?;
    }
    Ok(())
}

fn respond(
    owner: i32,
    mailbox: &Mailbox,
    wake: &dyn Fn(),
    payload: &[u8],
) -> Result<Vec<u8>, String> {
    if payload.is_empty() {
        let Some(input) = mailbox.wait_for_input() else {
            return Ok(vec![]);
        };
        let reply = format!(
            "v1\t{owner}\t{}\t{}\t{}",
            input.binding, input.event, input.value
        );
        if reply.len() > MAX_INPUT {
            return Err("desktop input exceeds 16 KiB".into());
        }
        return Ok(reply.into_bytes());
    }
    let nodes = parse(owner, payload).ok_or("invalid desktop v1 frame")?;
    if mailbox.offer(nodes) {
        wake();
        if mailbox.wait_for_commit() {
            return Ok(vec![b'+']);
        }
    }
    match mailbox.failure() {
        Some(error) => Err(error.to_string()),
        None => Ok(vec![]),
    }
}

struct Fields<'a>(&'a str);

impl<'a> Fields<'a> {
    fn field(&mut self) -> Option<&'a str> {
        let (size, values) = self.0.split_once(':')?;
        let (value, rest) = values.split_at_checked(size.parse().ok()?)?;
        self.0 = rest;
        Some(value)
    }

    fn number(&mut self) -> Option<i32> {
        self.field()?.parse().ok()
    }

    fn count(&mut self) -> Option<usize> {
        self.field()?.parse().ok()
    }
}

// Decode lengths without reserving from untrusted counts. Tree::stage checks
// topology, supported tags, scene contents and binding lifetimes on the UI.
fn parse(owner: i32, payload: &[u8]) -> Option<Vec<Node>> {
    let mut fields = Fields(std::str::from_utf8(payload).ok()?);
    if fields.field()? != "v1" || fields.number()? != owner {
        return None;
    }
    let mut nodes = Vec::new();
    for _ in 0..fields.count()? {
        let id = fields.number()?;
        let parent = fields.number()?;
        let tag = fields.field()?.to_owned();
        let text = fields.field()?.to_owned();
        let mut attrs = Vec::new();
        for _ in 0..fields.count()? {
            attrs.push((fields.field()?.to_owned(), fields.field()?.to_owned()));
        }
        let mut events = Vec::new();
        for _ in 0..fields.count()? {
            events.push((fields.field()?.to_owned(), fields.number()?));
        }
        if (tag == "text" && !(attrs.is_empty() && events.is_empty()))
            || (tag != "text" && !text.is_empty())
        {
            return None;
        }
        nodes.push(Node {
            id,
            parent,
            tag,
            text,
            attrs,
            events,
        });
    }
    fields.0.is_empty().then_some(nodes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Input, SendError};

    const BUTTON: &[u8] = b"2:v11:71:21:02:-16:button0:1:01:15:click1:31:11:04:text3:+1!1:01:0";

    #[test]
    fn parses_only_complete_batches_for_the_current_owner() {
        let nodes = parse(7, BUTTON).unwrap();
        assert_eq!(nodes[0].events, [("click".to_owned(), 3)]);
        assert_eq!(nodes[1].text, "+1!");
        assert_eq!(nodes[1].parent, 0);
        assert!(parse(6, BUTTON).is_none());
        for len in 0..BUTTON.len() {
            assert!(parse(7, &BUTTON[..len]).is_none());
        }
        assert!(parse(7, &[BUTTON, b"x"].concat()).is_none());
        let utf8 = "2:v11:71:11:02:-14:text4:あ:1:01:0";
        assert_eq!(parse(7, utf8.as_bytes()).unwrap()[0].text, "あ:");
        assert!(parse(7, utf8.replace("4:あ", "2:あ").as_bytes()).is_none());
        assert!(parse(7, b"2:v11:72:-1").is_none());
    }

    #[test]
    fn oversized_and_truncated_messages_fail_before_publication() {
        for bytes in [&u32::MAX.to_le_bytes()[..], &[5, 0, 0, 0, 1], &[1, 0]] {
            let mailbox = Mailbox::default();
            read_requests(bytes, &mailbox);
            let mut out = vec![];
            assert!(serve(7, &mailbox, &|| panic!("published invalid frame"), &mut out).is_err());
            assert_eq!(out[4], b'-');
            assert_eq!(
                u32::from_le_bytes(out[..4].try_into().unwrap()) as usize,
                out.len() - 4
            );
        }
    }

    #[test]
    fn replies_after_publication_and_emits_only_committed_input() {
        let mailbox = Arc::new(Mailbox::default());
        let inbox = Inbox(mailbox.clone());
        let event = Input {
            binding: 3,
            event: "click".into(),
            value: "A\tB\nα".into(),
        };
        let wake = || {
            let frame = mailbox.take().unwrap();
            assert_eq!(inbox.send(event.clone()), Err(SendError::Revoked));
            frame.accept();
            inbox.send(event.clone()).unwrap();
        };
        assert_eq!(respond(7, &mailbox, &wake, BUTTON).unwrap(), b"+");
        assert_eq!(
            respond(7, &mailbox, &wake, &[]).unwrap(),
            "v1\t7\t3\tclick\tA\tB\nα".as_bytes()
        );
        let reject = || mailbox.take().unwrap().reject("stage rejected".into());
        assert!(
            respond(7, &mailbox, &reject, BUTTON)
                .unwrap_err()
                .contains("stage rejected")
        );
        assert_eq!(inbox.send(event), Err(SendError::Closed));
        assert_eq!(mailbox.stats().commits, 1);
    }

    #[test]
    fn eof_wakes_an_idle_wait_and_detaches_input() {
        let mailbox = Arc::new(Mailbox::default());
        let worker = mailbox.clone();
        let thread = thread::spawn(move || respond(7, &worker, &|| unreachable!(), &[]));
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !mailbox.stats().parked {
            assert!(std::time::Instant::now() < deadline);
            thread::yield_now();
        }
        read_requests(&[][..], &mailbox);
        assert_eq!(thread.join().unwrap().unwrap(), Vec::<u8>::new());
        assert!(mailbox.closed());
        assert!(mailbox.wait_for_request().is_none());
    }
}
