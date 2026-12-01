//! The process-wide "stopping" state (`isStopping` in `src/lib/shutdown.ts`): set once SIGTERM / SIGINT came
//! (`server::shutdown`), read by long background work (a broadcast stops between two copies, the periodic jobs start no
//! new run) and awaited by the job loops.

use std::sync::atomic::{AtomicBool, Ordering};

use tokio::sync::Notify;

static STOPPING: AtomicBool = AtomicBool::new(false);
static STOPPED: Notify = Notify::const_new();

/// The server is stopping: from now on no new background work starts.
pub fn begin() {
    STOPPING.store(true, Ordering::SeqCst);
    STOPPED.notify_waiters();
}

pub fn is_stopping() -> bool {
    STOPPING.load(Ordering::SeqCst)
}

/// Resolves once [`begin`] was called (right away if it already was).
pub async fn stopped() {
    loop {
        // Created before the check: a `begin` in between still wakes it.
        let notified = STOPPED.notified();
        if is_stopping() {
            return;
        }
        notified.await;
    }
}
