//! # Feature: graceful stop on SIGTERM / SIGINT
//!
//! What Next's start-server and `src/lib/shutdown.ts` do for the Node server: once the stop signal comes, no new
//! connection is accepted and no new background run starts; the in-flight requests finish (for at most a drain
//! timeout), a job run in progress gets a little more (the settle time), what is left is aborted and the database pool
//! is closed; then `main` returns and the process exits 0.
//!
//! ## What is tested
//! `server::shutdown::serve_until` (src/shutdown.rs); `server::jobs::every` ending its loop on the stop is in
//! `job_stop.rs` (its own binary: the stopping state is process-wide).
//!
//! ## How
//! A router with a slow route served on a random port, plain blocking TCP clients, a oneshot channel standing for the
//! signal, jobs as plain tasks (a run that ends soon, one that never ends) and a lazy pool (no database needed).
//! `serve_until` is timed from the signal to its return.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::routing::get;
use axum::Router;
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

fn slow_app(delay: Duration) -> Router {
    Router::new().route(
        "/slow",
        get(move || async move {
            tokio::time::sleep(delay).await;
            "done"
        }),
    )
}

/// One blocking HTTP/1.1 request; the whole response, or the I/O error.
fn request(addr: std::net::SocketAddr) -> std::io::Result<String> {
    let mut s = TcpStream::connect(addr)?;
    s.set_read_timeout(Some(Duration::from_secs(3)))?;
    s.write_all(b"GET /slow HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\r\n")?;
    let mut out = String::new();
    s.read_to_string(&mut out)?;
    Ok(out)
}

fn lazy_pool() -> sqlx::PgPool {
    sqlx::PgPool::connect_lazy("postgres://nobody@127.0.0.1:1/none").unwrap()
}

struct Running {
    addr: std::net::SocketAddr,
    stop: oneshot::Sender<()>,
    pool: sqlx::PgPool,
    served: JoinHandle<bool>,
}

async fn start(delay: Duration, drain: Duration, settle: Duration, jobs: Vec<JoinHandle<()>>) -> Running {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (stop, rx) = oneshot::channel::<()>();
    let pool = lazy_pool();
    let served = tokio::spawn(server::shutdown::serve_until(
        listener,
        slow_app(delay),
        async move {
            let _ = rx.await;
        },
        drain,
        settle,
        jobs,
        pool.clone(),
    ));
    Running { addr, stop, pool, served }
}

/// The request in flight when the signal comes is answered; a new connection is refused; a job run that ends soon is
/// awaited (not cut), one that never ends is aborted after the settle time; the pool is closed; the drain reports it
/// finished in time, and the whole stop takes the request's time plus the settle time.
#[tokio::test]
async fn the_in_flight_request_and_the_running_job_finish_then_everything_stops() {
    let runs_done = Arc::new(AtomicUsize::new(0));
    let done = runs_done.clone();
    let finishing = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(800)).await;
        done.fetch_add(1, Ordering::SeqCst);
    });
    let endless = tokio::spawn(std::future::pending::<()>());
    let endless_handle = endless.abort_handle();
    let r = start(Duration::from_millis(500), Duration::from_secs(5), Duration::from_millis(600), vec![finishing, endless]).await;
    let addr = r.addr;
    let in_flight = tokio::task::spawn_blocking(move || request(addr));
    tokio::time::sleep(Duration::from_millis(100)).await;
    let t0 = Instant::now();
    r.stop.send(()).unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(request(addr).is_err(), "a new connection is refused while draining");
    assert!(platform::shutdown::is_stopping());

    let answer = in_flight.await.unwrap().unwrap();
    assert!(answer.starts_with("HTTP/1.1 200"), "{answer}");
    assert!(answer.ends_with("done"));
    assert!(r.served.await.unwrap(), "drained in time");
    let took = t0.elapsed();
    // About 0.4 s of drain, then the settle time (0.6 s) runs out on the endless job.
    assert!(took >= Duration::from_millis(900) && took < Duration::from_millis(2_000), "{took:?}");
    assert_eq!(runs_done.load(Ordering::SeqCst), 1, "the job run in progress was awaited");
    assert!(endless_handle.is_finished(), "the endless job was aborted");
    assert!(r.pool.is_closed());
}

/// A request that outlives the drain timeout is dropped: `serve_until` returns right after the timeout (plus nothing,
/// with no job), well before the request would have ended.
#[tokio::test]
async fn a_hanging_request_cannot_hold_the_stop() {
    let r = start(Duration::from_secs(30), Duration::from_millis(300), Duration::from_millis(500), Vec::new()).await;
    let addr = r.addr;
    let in_flight = tokio::task::spawn_blocking(move || request(addr));
    tokio::time::sleep(Duration::from_millis(100)).await;
    let t0 = Instant::now();
    r.stop.send(()).unwrap();
    let drained = tokio::time::timeout(Duration::from_secs(2), r.served).await.expect("the stop completes within its bound");
    let took = t0.elapsed();
    assert!(!drained.unwrap(), "the drain timed out");
    assert!(took >= Duration::from_millis(300) && took < Duration::from_millis(800), "{took:?}");
    assert!(r.pool.is_closed());
    let cut = in_flight.await.unwrap();
    assert!(!cut.map(|a| a.starts_with("HTTP/1.1 200")).unwrap_or(false), "the hanging request got no answer");
}
