//! # Feature: the background job loops end on the stop
//!
//! Once the server is stopping (`platform::shutdown`, set by `serve_until` on SIGTERM / SIGINT), a job loop waiting for
//! its next tick ends right away, and one in the middle of a run ends as soon as the run does, without starting
//! another; so `serve_until` waits for the run in progress, not for the next period.
//!
//! ## What is tested
//! `server::jobs::every` with `platform::shutdown::begin` (one test: the stopping state is process-wide).
//!
//! ## How
//! Two loops, one idle (an hour between runs), one busy (a 400 ms run every 10 ms), stopped 100 ms after start.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[tokio::test]
async fn the_job_loops_end_on_the_stop_without_a_new_run() {
    let idle_runs = Arc::new(AtomicUsize::new(0));
    let busy_runs = Arc::new(AtomicUsize::new(0));
    let i = idle_runs.clone();
    let idle = server::jobs::every("idle", Duration::from_secs(3600), move || {
        let i = i.clone();
        async move {
            i.fetch_add(1, Ordering::SeqCst);
        }
    });
    let b = busy_runs.clone();
    let busy = server::jobs::every("busy", Duration::from_millis(10), move || {
        let b = b.clone();
        async move {
            tokio::time::sleep(Duration::from_millis(400)).await;
            b.fetch_add(1, Ordering::SeqCst);
        }
    });
    tokio::time::sleep(Duration::from_millis(100)).await;
    let t0 = Instant::now();
    platform::shutdown::begin();
    tokio::time::timeout(Duration::from_millis(100), idle).await.expect("the idle loop ends at once").unwrap();
    tokio::time::timeout(Duration::from_secs(2), busy).await.expect("the busy loop ends after its run").unwrap();
    let took = t0.elapsed();
    assert!(took >= Duration::from_millis(250) && took < Duration::from_millis(1_000), "{took:?}");
    assert_eq!(idle_runs.load(Ordering::SeqCst), 1, "only the run at start");
    assert_eq!(busy_runs.load(Ordering::SeqCst), 1, "the run in progress finished, no new one started");
}
