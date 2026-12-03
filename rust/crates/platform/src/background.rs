//! Work started after the answer is decided and never awaited by the request (`src/server/background.ts`): an email sent
//! (and the token written for it) only for a known address must not make the answer slower, or fail it, for that address
//! only. A failure is logged, never returned.

use std::future::Future;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use crate::error::Result;

static PENDING: AtomicUsize = AtomicUsize::new(0);

/// Decrements the count even when the task is dropped (its runtime ended first, as in tests).
struct Running;

impl Drop for Running {
    fn drop(&mut self) {
        PENDING.fetch_sub(1, Ordering::SeqCst);
    }
}

/// `inBackground(label, task)`.
pub fn in_background<F>(label: &'static str, task: F)
where
    F: Future<Output = Result<()>> + Send + 'static,
{
    PENDING.fetch_add(1, Ordering::SeqCst);
    let running = Running;
    tokio::spawn(async move {
        let _running = running;
        if let Err(e) = task.await {
            eprintln!("{label} failed {e:?}");
        }
    });
}

/// `settleBackground()` (tests): waits until no task started with [`in_background`] is still running, in any test of
/// the process.
pub async fn settle() {
    while PENDING.load(Ordering::SeqCst) > 0 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}
