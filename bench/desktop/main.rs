//! Headless frame time from submitting a new frame number through applying
//! the VM's ordered projection. Correctness checks run outside the timer.
use flick_vm::embed::{
    CallOutcome, EmbedStepOutcome, EmbedValue as V, EmbeddedVm, ExportedFunction,
};
use flick_vm::sandbox::SandboxConfig;
use std::alloc::{GlobalAlloc, Layout, System};
mod screen;
use screen::Screen;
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

fn render(vm: &mut EmbeddedVm, view: &ExportedFunction, frame: i32) -> V {
    vm.start_call(view, &[V::Int(frame)]).expect("start frame");
    loop {
        match vm.step(65_536).expect("advance frame") {
            EmbedStepOutcome::Yielded { .. } => (),
            EmbedStepOutcome::Completed(CallOutcome::Returned(rows)) => return rows,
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
    let module = match args.get(6).map(String::as_str) {
        Some("reference-list") => "Frames",
        None | Some("vm-int-columns") => "Columns",
        other => panic!("unknown executor: {other:?}"),
    };
    for name in ["list", "widgets", "stream"] {
        let samples = if name == "list" {
            list_samples
        } else {
            samples
        };
        let mut vm = EmbeddedVm::new(SandboxConfig::untrusted());
        if module == "Columns" {
            flick_vm::embed::int_columns::register(&mut vm).expect("register column operations");
        }
        vm.load_image_file(&args[1])
            .expect("load frame projections");
        let view = vm.lookup_export(module, name).expect("frame function");
        let mut screen = Screen::default();
        for frame in 0..(warmup + samples) {
            let allocs = ALLOCATIONS.load(Relaxed);
            let started = Instant::now();
            match render(&mut vm, &view, frame) {
                V::Bytes(bytes) if module == "Columns" && name != "stream" => {
                    screen.apply_packed(frame, &bytes);
                }
                V::List(rows) if module == "Frames" || name == "stream" => {
                    screen.apply(frame, rows)
                }
                _ => panic!("unexpected {module}.{name} row format"),
            }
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
