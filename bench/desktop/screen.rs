//! The three projections use dense integer keys and signed decimal labels.
//! Retain the actual text in place, independently of its position in a frame.
use super::V;

const KEYS: usize = 10_000;

#[derive(Clone, Default)]
struct Cell {
    frame: i32,
    text: [u8; 11],
    // A zero length means absent. Decimal zero is one byte.
    len: u8,
}

impl Cell {
    fn label(&self) -> &[u8] {
        &self.text[..self.len as usize]
    }
}

pub(super) struct Screen {
    cells: Vec<Cell>,
    order: Vec<i32>,
    previous: Vec<i32>,
    patches: usize,
}

impl Default for Screen {
    fn default() -> Self {
        Self {
            cells: vec![Cell::default(); KEYS],
            order: Vec::with_capacity(KEYS),
            previous: Vec::with_capacity(KEYS),
            patches: 0,
        }
    }
}

impl Screen {
    fn begin(&mut self) {
        std::mem::swap(&mut self.previous, &mut self.order);
        self.order.clear();
        self.patches = 0;
    }

    fn put(&mut self, frame: i32, key: i32, label: &[u8]) {
        let cell = self.cells.get_mut(key as usize).expect("invalid row key");
        assert!(cell.len == 0 || cell.frame != frame, "repeated row key");
        assert!(decimal(label), "invalid decimal label");
        cell.frame = frame;
        if cell.label() != label {
            self.patches += 1;
            cell.text[..label.len()].copy_from_slice(label);
            cell.len = label.len() as u8;
        }
        self.order.push(key);
    }

    fn finish(&mut self, frame: i32) {
        for &key in &self.previous {
            let cell = &mut self.cells[key as usize];
            if cell.frame != frame {
                cell.len = 0;
            }
        }
    }

    pub(super) fn apply(&mut self, frame: i32, rows: Vec<V>) {
        self.begin();
        for row in rows {
            let V::Tuple(fields) = row else {
                panic!("expected a row")
            };
            let [V::Int(key), V::String(label)] = fields.as_slice() else {
                panic!("expected key and text")
            };
            self.put(frame, *key, label.as_bytes());
        }
        self.finish(frame);
    }

    pub(super) fn apply_packed(&mut self, frame: i32, mut bytes: &[u8]) {
        self.begin();
        while !bytes.is_empty() {
            let [a, b, c, d, len, rest @ ..] = bytes else {
                panic!("truncated row header")
            };
            let key = i32::from_le_bytes([*a, *b, *c, *d]);
            let (label, tail) = rest
                .split_at_checked(*len as usize)
                .expect("truncated row text");
            self.put(frame, key, label);
            bytes = tail;
        }
        self.finish(frame);
    }

    pub(super) fn verify(&self, name: &str, frame: i32) {
        let active = self.cells.iter().filter(|cell| cell.len != 0).count();
        assert_eq!(self.order.len(), active);
        match name {
            "list" | "widgets" => {
                let count = if name == "list" { 10_000 } else { 1_000 };
                let expected = (0..count).filter(|key| name == "widgets" || (key + frame) % 5 != 0);
                assert!(expected.eq(self.order.iter().copied()), "wrong keyed order");
                assert_eq!(self.patches, self.order.len());
                for &key in &self.order {
                    assert_eq!(
                        self.cells[key as usize].label(),
                        (frame + key).to_string().as_bytes()
                    );
                }
            }
            "stream" => {
                let tick = frame % 120;
                let start = tick * 10_000 / 120;
                let end = (tick + 1) * 10_000 / 120;
                let count = end - start;
                assert_eq!(self.order, [0, 1]);
                assert_eq!(self.cells[0].label(), count.to_string().as_bytes());
                assert_eq!(
                    self.cells[1].label(),
                    ((start + end - 1) * count / 2).to_string().as_bytes()
                );
            }
            _ => unreachable!(),
        }
    }
}

fn decimal(label: &[u8]) -> bool {
    if label == b"0" {
        return true;
    }
    let digits = label.strip_prefix(b"-").unwrap_or(label);
    if !matches!(digits.first(), Some(b'1'..=b'9')) || !digits.iter().all(u8::is_ascii_digit) {
        return false;
    }
    let limit = if label[0] == b'-' {
        b"2147483648"
    } else {
        b"2147483647"
    };
    digits.len() < 10 || (digits.len() == 10 && digits <= limit)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(key: i32, label: &[u8]) -> Vec<u8> {
        let mut bytes = key.to_le_bytes().to_vec();
        bytes.push(label.len() as u8);
        bytes.extend_from_slice(label);
        bytes
    }

    #[test]
    fn moves_keep_cells_but_reinsertion_patches_again() {
        let mut screen = Screen::default();
        screen.apply(
            0,
            vec![
                V::Tuple(vec![V::Int(9999), V::String(i32::MIN.to_string())]),
                V::Tuple(vec![V::Int(3), V::String("0".into())]),
            ],
        );
        assert_eq!(screen.patches, 2);
        let zero = row(3, b"0");
        let min = row(9999, b"-2147483648");
        screen.apply_packed(1, &[zero.as_slice(), min.as_slice()].concat());
        assert_eq!(screen.order, [3, 9999]);
        assert_eq!(screen.patches, 0);
        screen.apply_packed(2, &row(9999, b"2147483647"));
        assert_eq!(screen.patches, 1);
        assert!(screen.cells[3].label().is_empty());
        screen.apply_packed(3, &zero);
        assert_eq!(screen.patches, 1);
        screen.apply_packed(4, &[]);
        assert!(screen.order.is_empty());
        assert!(screen.cells.iter().all(|cell| cell.label().is_empty()));
    }

    #[test]
    fn rejects_corrupt_rows() {
        for bytes in [
            vec![1, 0, 0, 0],
            vec![1, 0, 0, 0, 2, b'1'],
            row(-1, b"1"),
            row(10_000, b"1"),
            row(0, b""),
            row(0, b"01"),
            row(0, b"-0"),
            row(0, b"1x"),
            row(0, b"2147483648"),
            row(0, b"-2147483649"),
            row(0, b"123456789012"),
            [row(3, b"0"), row(3, b"1")].concat(),
        ] {
            assert!(
                std::panic::catch_unwind(|| Screen::default().apply_packed(0, &bytes)).is_err(),
                "{bytes:?}"
            );
        }
    }
}
