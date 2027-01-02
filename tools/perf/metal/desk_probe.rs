//! Compiled only in the isolated copy of wgpu-hal used by the macOS profiler.
//! Desk owns a single window and one graphics queue. Number every handoff,
//! including startup and extra repaints. GPU callbacks may arrive out of order.
use super::{MTLCommandBuffer, MTLDrawable, NonNull, ProtocolObject};
use core::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::io::Write;
use std::time::{SystemTime, UNIX_EPOCH};

#[link(name = "QuartzCore", kind = "framework")]
unsafe extern "C" {
    fn CACurrentMediaTime() -> f64;
}

static SERIAL: AtomicUsize = AtomicUsize::new(1);
static BUFFERS: AtomicUsize = AtomicUsize::new(0);

fn ns(seconds: f64) -> u64 {
    (seconds * 1e9).round() as u64
}

pub(super) fn draw(buffer: &ProtocolObject<dyn MTLCommandBuffer>) {
    let serial = SERIAL.load(Relaxed);
    BUFFERS.fetch_add(1, Relaxed);
    let completed =
        block2::RcBlock::new(move |raw: NonNull<ProtocolObject<dyn MTLCommandBuffer>>| {
            // SAFETY: Metal gives this handler its live, completed MTLCommandBuffer.
            // The two timestamp getters have the CFTimeInterval (double) ABI.
            let (start, end): (f64, f64) = unsafe {
                let buffer = raw.as_ref();
                (
                    objc2::msg_send![buffer, GPUStartTime],
                    objc2::msg_send![buffer, GPUEndTime],
                )
            };
            let _ = std::writeln!(
                std::io::stderr(),
                "desk.g,{serial},{},{}",
                ns(start),
                ns(end)
            );
        });
    // SAFETY: Metal copies this correctly typed block before returning. It
    // captures only the integer serial and does not retain the command buffer.
    unsafe { buffer.addCompletedHandler(block2::RcBlock::as_ptr(&completed)) };
}

pub(super) fn handoff(drawable: &ProtocolObject<dyn MTLDrawable>) {
    let serial = SERIAL.fetch_add(1, Relaxed);
    let buffers = BUFFERS.swap(0, Relaxed);
    let shown = block2::RcBlock::new(move |raw: NonNull<ProtocolObject<dyn MTLDrawable>>| {
        // SAFETY: the drawable lives for this callback. presentedTime returns
        // a CFTimeInterval, including zero for an image that was never shown.
        let presented: f64 = unsafe { objc2::msg_send![raw.as_ref(), presentedTime] };
        let _ = std::writeln!(std::io::stderr(), "desk.p,{serial},{}", ns(presented));
    });
    // SAFETY: the block has Metal's presented handler signature and captures
    // no references. The profiling launcher requires macOS 11 or later.
    unsafe { drawable.addPresentedHandler(block2::RcBlock::as_ptr(&shown)) };
    // SAFETY: QuartzCore's process-independent host clock takes no arguments.
    let ca = ns(unsafe { CACurrentMediaTime() });
    let epoch = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let _ = std::writeln!(std::io::stderr(), "desk.q,{serial},{epoch},{ca},{buffers}");
}
