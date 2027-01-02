use std::collections::{BTreeMap, BTreeSet, VecDeque};

const MAX_FRAME: usize = 1 << 20;
const MAX_INPUT: usize = 16 << 10;
const MAX_PENDING: usize = 32;

// UTF-8 byte lengths let text and attribute values contain separators, newlines
// and NUL. The parser borrows the argument until the entire batch validates.
struct Fields<'a>(&'a str);

impl<'a> Fields<'a> {
    fn field(&mut self) -> Option<&'a str> {
        let (prefix, rest) = self.0.split_once(':')?;
        let (value, rest) = rest.split_at_checked(prefix.parse().ok()?)?;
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

#[derive(Default)]
struct Frame {
    nodes: BTreeSet<i32>,
    bindings: BTreeMap<i32, (i32, String)>,
    labels: Vec<String>,
}

impl Frame {
    fn parse(bytes: &[u8], attachment: i32) -> Option<Self> {
        if bytes.len() > MAX_FRAME {
            return None;
        }
        let mut fields = Fields(std::str::from_utf8(bytes).ok()?);
        if fields.field()? != "v1" || fields.number()? != attachment {
            return None;
        }
        let mut frame = Frame::default();
        let mut ancestors = vec![-1];
        for _ in 0..fields.count()? {
            let id = fields.number()?;
            let parent = fields.number()?;
            if id < 0 || !frame.nodes.insert(id) {
                return None;
            }
            // In preorder a parent must still be on the active path.
            while *ancestors.last()? != parent {
                ancestors.pop();
            }
            let tag = fields.field()?;
            let text = fields.field()?;
            let attrs = fields.count()?;
            match tag {
                "text" if attrs == 0 => frame.labels.push(text.to_owned()),
                "stack" | "row" | "list" | "button" | "input" | "image" | "link" | "scroll"
                    if text.is_empty() =>
                {
                    ancestors.push(id)
                }
                _ => return None,
            }
            for _ in 0..attrs {
                fields.field()?;
                fields.field()?;
            }
            for _ in 0..fields.count()? {
                let name = fields.field()?;
                let binding = fields.number()?;
                if tag == "text"
                    || binding < 0
                    || !matches!(
                        name,
                        "click" | "input" | "key" | "focus" | "blur" | "submit" | "enter" | "leave"
                    )
                    || frame
                        .bindings
                        .insert(binding, (id, name.to_owned()))
                        .is_some()
                {
                    return None;
                }
            }
        }
        fields.0.is_empty().then_some(frame)
    }
}

struct Event {
    binding: i32,
    bytes: Vec<u8>,
}

#[derive(Default)]
pub struct Host {
    next: i32,
    attachment: Option<i32>,
    frame: Frame,
    queue: VecDeque<Event>,
    last_binding: Option<i32>,
    closed: usize,
}

#[derive(Debug, PartialEq)]
pub enum Offer {
    Accepted = 1,
    Stale = 0,
    Overflow = -1,
    Invalid = -2,
}

impl Host {
    pub fn open(&mut self) -> i32 {
        if self.attachment.is_some() || self.next == i32::MAX {
            return 0;
        }
        self.next += 1;
        self.attachment = Some(self.next);
        self.next
    }

    pub fn close(&mut self, attachment: i32) -> bool {
        if self.attachment != Some(attachment) {
            return false;
        }
        self.attachment = None;
        self.frame = Frame::default();
        self.queue.clear();
        self.last_binding = None;
        self.closed += 1;
        true
    }

    pub fn commit(&mut self, attachment: i32, bytes: &[u8]) -> bool {
        if self.attachment != Some(attachment) {
            return false;
        }
        let Some(next) = Frame::parse(bytes, attachment) else {
            self.close(attachment);
            return false;
        };
        // Ui.Host allocates monotonically. A binding cannot be reassigned to
        // another node or resurrected after the host has revoked it.
        for (&id, entry) in &next.bindings {
            if self.last_binding.is_some_and(|last| id <= last)
                && self.frame.bindings.get(&id) != Some(entry)
            {
                self.close(attachment);
                return false;
            }
        }
        self.last_binding = self
            .last_binding
            .max(next.bindings.keys().next_back().copied());
        self.queue
            .retain(|event| next.bindings.contains_key(&event.binding));
        self.frame = next;
        true
    }

    pub fn offer(&mut self, bytes: &[u8]) -> Offer {
        if bytes.len() > MAX_INPUT {
            return Offer::Invalid;
        }
        let Ok(line) = std::str::from_utf8(bytes) else {
            return Offer::Invalid;
        };
        let mut fields = line.splitn(5, '\t');
        let (Some("v1"), Some(owner), Some(id), Some(name), Some(_)) = (
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
        ) else {
            return Offer::Invalid;
        };
        let (Ok(owner), Ok(binding)) = (owner.parse::<i32>(), id.parse::<i32>()) else {
            return Offer::Invalid;
        };
        if self.attachment != Some(owner)
            || self
                .frame
                .bindings
                .get(&binding)
                .is_none_or(|(_, expected)| expected != name)
        {
            return Offer::Stale;
        }
        if self.queue.len() == MAX_PENDING {
            return Offer::Overflow;
        }
        self.queue.push_back(Event {
            binding,
            bytes: bytes.to_vec(),
        });
        Offer::Accepted
    }

    /// Closed is an empty payload. Only None means the caller should park.
    pub fn take(&mut self, owner: i32) -> Option<Vec<u8>> {
        if self.attachment != Some(owner) {
            return Some(Vec::new());
        }
        self.queue.pop_front().map(|event| event.bytes)
    }

    pub fn rendered(&self, owner: i32) -> String {
        if self.attachment == Some(owner) {
            self.frame.labels.join("\n")
        } else {
            String::new()
        }
    }

    pub fn stats(&self) -> String {
        format!(
            "nodes={} bindings={} queued={} closes={}",
            self.frame.nodes.len(),
            self.frame.bindings.len(),
            self.queue.len(),
            self.closed
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(owner: i32, binding: i32) -> Vec<u8> {
        let fields = [
            "v1",
            &owner.to_string(),
            "2",
            "0",
            "-1",
            "button",
            "",
            "1",
            "aria-label",
            "Я\n:",
            "1",
            "click",
            &binding.to_string(),
            "1",
            "0",
            "text",
            "Я\n:",
            "0",
            "0",
        ];
        fields
            .iter()
            .map(|f| format!("{}:{f}", f.len()))
            .collect::<String>()
            .into_bytes()
    }

    #[test]
    fn late_or_revoked_input_cannot_escape_its_attachment() {
        let mut host = Host::default();
        let id = host.open();
        let click = b"v1\t1\t0\tclick\t";
        assert_eq!(host.offer(click), Offer::Stale);
        assert!(host.commit(id, &frame(id, 0)));
        assert_eq!(host.rendered(id), "Я\n:");
        assert_eq!(host.offer(b"v1\t1\t0\tinput\tBad"), Offer::Stale);
        assert_eq!(host.offer(click), Offer::Accepted);
        assert!(host.commit(id, &frame(id, 1)));
        assert_eq!(host.take(id), None);
        assert_eq!(host.offer(click), Offer::Stale);
        assert!(!host.commit(id, &frame(id, 0)));
        assert_eq!(host.take(id), Some(vec![]));
        let next = host.open();
        assert!(host.commit(next, &frame(next, 0)));
        assert!(!host.close(id));
        assert_eq!(host.offer(click), Offer::Stale);
        assert!(host.close(next));
        assert!(!host.close(next));
        assert_eq!(host.stats(), "nodes=0 bindings=0 queued=0 closes=2");
    }

    #[test]
    fn malformed_commit_never_leaves_a_partly_active_table() {
        let mut host = Host::default();
        for cut in 0..frame(1, 0).len() {
            let id = host.open();
            assert!(host.commit(id, &frame(id, 0)));
            assert!(!host.commit(id, &frame(id, 1)[..cut]));
            assert!(host.frame.bindings.is_empty());
            assert!(host.frame.nodes.is_empty());
            assert!(host.attachment.is_none());
        }
        let id = host.open();
        assert!(!host.commit(id, &[0; MAX_FRAME + 1]));
        assert_eq!(host.offer(&[0; MAX_INPUT + 1]), Offer::Invalid);
        assert_eq!(host.offer(b"v2\t1\t0\tclick\t"), Offer::Invalid);
    }

    #[test]
    fn full_queue_rejects_newest_and_close_does_not_need_a_slot() {
        let mut host = Host::default();
        let id = host.open();
        assert!(host.commit(id, &frame(id, 0)));
        for round in 0..2 {
            for i in 0..MAX_PENDING {
                assert_eq!(
                    host.offer(format!("v1\t1\t0\tclick\t{i}").as_bytes()),
                    Offer::Accepted
                );
            }
            assert_eq!(host.offer(b"v1\t1\t0\tclick\textra"), Offer::Overflow);
            if round == 0 {
                for i in 0..MAX_PENDING {
                    assert_eq!(
                        host.take(id),
                        Some(format!("v1\t1\t0\tclick\t{i}").into_bytes())
                    );
                }
            }
        }
        assert_eq!(host.queue.len(), MAX_PENDING);
        assert!(host.close(id));
        assert_eq!(host.take(id), Some(Vec::new()));
    }
}
