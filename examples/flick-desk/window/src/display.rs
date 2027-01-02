// The AppKit display link and Desk's window callbacks share the main thread.
use std::cell::Cell;

thread_local! {
    static PENDING: Cell<Option<Box<dyn FnOnce()>>> = const { Cell::new(None) };
}

unsafe extern "C" {
    fn desk_display(tick: Option<extern "C" fn()>);
}

extern "C" fn tick() {
    if let Some(send) = PENDING.take() {
        send();
    }
}

pub fn next(send: Box<dyn FnOnce()>) {
    assert!(PENDING.replace(Some(send)).is_none());
    // SAFETY: this is called from a main-thread window callback. The C
    // function retains only a static function pointer and never a Rust value.
    unsafe { desk_display(Some(tick)) };
}

pub fn stop() {
    // SAFETY: returning from the event loop on the same thread. Invalidate
    // the display link before releasing a possibly pending inbox.
    unsafe { desk_display(None) };
    PENDING.take();
}
