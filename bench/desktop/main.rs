//! Headless frame time from submitting a new frame number through applying
//! the VM's ordered projection. Correctness checks run outside the timer.
use flick_vm::embed::{
    CallOutcome, EmbedStepOutcome, EmbedValue as V, EmbeddedVm, ExportedFunction,
};
use flick_vm::sandbox::SandboxConfig;
use std::alloc::{GlobalAlloc, Layout, System};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::time::Instant;

struct Count;
static ALLOCATIONS: AtomicU64 = AtomicU64::new(0);

#[global_allocator]
static ALLOCATOR: Count = Count;

// SAFETY: every pointer, size and layout is passed unchanged to System.
// Counting has no allocation or reentry. Only this benchmark binary opts in.
unsafe impl GlobalAlloc for Count {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        ALLOCATIONS.fetch_add(1, Relaxed);
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        ALLOCATIONS.fetch_add(1, Relaxed);
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        ALLOCATIONS.fetch_add(1, Relaxed);
        unsafe { System.realloc(ptr, layout, size) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[derive(Default)]
struct Screen {
    cells: HashMap<i32, (i32, String)>,
    order: Vec<i32>,
    patches: usize,
}

impl Screen {
    fn apply(&mut self, frame: i32, rows: Vec<V>) {
        self.order.clear();
        self.patches = 0;
        for row in rows {
            let V::Tuple(mut fields) = row else {
                panic!("expected a row")
            };
            let Some(V::String(label)) = fields.pop() else {
                panic!("expected text")
            };
            let [V::Int(key)] = fields.as_slice() else {
                panic!("expected key")
            };
            self.order.push(*key);
            let cell = self
                .cells
                .entry(*key)
                .or_insert_with(|| (-1, String::new()));
            assert_ne!(cell.0, frame, "repeated row key");
            cell.0 = frame;
            if cell.1 != label {
                self.patches += 1;
                cell.1 = label;
            }
        }
        self.cells.retain(|_, (last, _)| *last == frame);
    }

    fn verify(&self, name: &str, frame: i32) {
        assert_eq!(self.order.len(), self.cells.len());
        match name {
            "list" | "widgets" => {
                let count = if name == "list" { 10_000 } else { 1_000 };
                let expected = (0..count).filter(|key| name == "widgets" || (key + frame) % 5 != 0);
                assert!(expected.eq(self.order.iter().copied()), "wrong keyed order");
                assert_eq!(self.patches, self.order.len());
                for key in &self.order {
                    assert_eq!(self.cells[key].1, (frame + key).to_string());
                }
            }
            "stream" => {
                let tick = frame % 120;
                let start = tick * 10_000 / 120;
                let end = (tick + 1) * 10_000 / 120;
                let count = end - start;
                assert_eq!(self.order, [0, 1]);
                assert_eq!(self.cells[&0].1, count.to_string());
                assert_eq!(
                    self.cells[&1].1,
                    ((start + end - 1) * count / 2).to_string()
                );
            }
            _ => unreachable!(),
        }
    }
}

fn render(vm: &mut EmbeddedVm, view: &ExportedFunction, frame: i32) -> Vec<V> {
    vm.start_call(view, &[V::Int(frame)]).expect("start frame");
    loop {
        match vm.step(65_536).expect("advance frame") {
            EmbedStepOutcome::Yielded { .. } => (),
            EmbedStepOutcome::Completed(CallOutcome::Returned(V::List(rows))) => return rows,
            other => panic!("unexpected frame outcome: {other:?}"),
        }
    }
}

fn main() {
    let args: Vec<_> = std::env::args().collect();
    let warmup: i32 = args[2].parse().expect("warmup");
    let samples: i32 = args[3].parse().expect("samples");
    assert!(warmup >= 0 && samples > 0 && warmup <= 1_000_000 - samples);
    let list_samples: i32 = args
        .get(5)
        .map_or(samples, |n| n.parse().expect("list samples"));
    assert!(list_samples > 0 && list_samples <= 1_000_000 - warmup);
    for name in ["list", "widgets", "stream"] {
        let samples = if name == "list" {
            list_samples
        } else {
            samples
        };
        let mut vm = EmbeddedVm::new(SandboxConfig::untrusted());
        vm.load_image_file(&args[1]).expect("load Frames.fvm");
        let view = vm.lookup_export("Frames", name).expect("frame function");
        let mut screen = Screen::default();
        for frame in 0..(warmup + samples) {
            let allocs = ALLOCATIONS.load(Relaxed);
            let started = Instant::now();
            let rows = render(&mut vm, &view, frame);
            screen.apply(frame, rows);
            let elapsed = started.elapsed().as_nanos();
            let allocated = ALLOCATIONS.load(Relaxed) - allocs;
            screen.verify(name, frame);
            if frame >= warmup {
                println!("{name},{elapsed},{allocated}");
            }
        }
        vm.shutdown().expect("clean shutdown");
    }
    if let Some(image) = args.get(4) {
        history(image, warmup, samples);
    }
}

/// Sample the full runner separately to expose the cost of retained history.
fn history(image: &str, warmup: i32, samples: i32) {
    use flick_desktop_runner::{Input, Runner};
    use std::sync::mpsc;
    use std::time::Duration;
    let (wake, events) = mpsc::channel();
    let mut runner = Runner::launch(image, "Counter", move || {
        let _ = wake.send(());
    })
    .expect("launch Counter");
    let wait = || {
        events
            .recv_timeout(Duration::from_secs(60))
            .expect("Counter wake")
    };
    wait();
    runner.try_frame().expect("initial Counter").accept();
    for frame in 1..=warmup + samples {
        let input = Input {
            binding: 0,
            event: "click".into(),
            value: String::new(),
        };
        let allocs = ALLOCATIONS.load(Relaxed);
        let start = Instant::now();
        runner.send(input).expect("send click");
        wait();
        let receipt = runner.try_frame().expect("Counter update");
        let text = receipt.nodes[1].text.clone();
        receipt.accept();
        let ns = start.elapsed().as_nanos();
        let allocated = ALLOCATIONS.load(Relaxed) - allocs;
        assert_eq!(text, frame.to_string());
        if frame > warmup {
            println!("history,{ns},{allocated}");
        }
    }
    let stats = runner.close().expect("Counter shutdown");
    assert_eq!((stats.finalizers, stats.heap_slots), (1, 0));
}
