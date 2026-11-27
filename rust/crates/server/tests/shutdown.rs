//! # Feature: graceful stop on SIGTERM / SIGINT
//!
//! What Next's start-server and `src/lib/shutdown.ts` do for the Node server: once the stop signal comes, no new
//! connection is accepted, the in-flight requests finish (for at most a drain timeout), the periodic jobs stop and the
//! database pool is closed, then `main` returns and the process exits 0.
//!
//! ## What is tested
//! `server::shutdown::serve_until` (src/shutdown.rs).
//!
//! ## How
//! A router with a slow route served on a random port, plain blocking TCP clients, a oneshot channel standing for the
//! signal, a job that would run forever and a lazy pool (no database needed).

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::{Duration, Instant};

use axum::routing::get;
use axum::Router;
use tokio::net::TcpListener;
use tokio::sync::oneshot;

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
    job: tokio::task::AbortHandle,
    pool: sqlx::PgPool,
    served: tokio::task::JoinHandle<bool>,
}

async fn start(delay: Duration, drain: Duration) -> Running {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (stop, rx) = oneshot::channel::<()>();
    let job = tokio::spawn(std::future::pending::<()>());
    let pool = lazy_pool();
    let job_handle = job.abort_handle();
    let served = tokio::spawn(server::shutdown::serve_until(
        listener,
        slow_app(delay),
        async move {
            let _ = rx.await;
        },
        drain,
        vec![job],
        pool.clone(),
    ));
    Running { addr, stop, job: job_handle, pool, served }
}

/// The request in flight when the signal comes is answered; a new connection is refused; the job is stopped and the
/// pool closed; the drain reports it finished in time.
#[tokio::test]
async fn the_in_flight_request_finishes_then_everything_stops() {
    let r = start(Duration::from_millis(500), Duration::from_secs(5)).await;
    let addr = r.addr;
    let in_flight = tokio::task::spawn_blocking(move || request(addr));
    tokio::time::sleep(Duration::from_millis(100)).await;
    r.stop.send(()).unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(request(addr).is_err(), "a new connection is refused while draining");

    let answer = in_flight.await.unwrap().unwrap();
    assert!(answer.starts_with("HTTP/1.1 200"), "{answer}");
    assert!(answer.ends_with("done"));
    assert!(r.served.await.unwrap(), "drained in time");
    assert!(r.job.is_finished());
    assert!(r.pool.is_closed());
}

/// A request that outlives the drain timeout is dropped: the server still stops, right after the timeout.
#[tokio::test]
async fn a_hanging_request_cannot_hold_the_stop() {
    let r = start(Duration::from_secs(30), Duration::from_millis(300)).await;
    let addr = r.addr;
    let in_flight = tokio::task::spawn_blocking(move || request(addr));
    tokio::time::sleep(Duration::from_millis(100)).await;
    let t0 = Instant::now();
    r.stop.send(()).unwrap();
    assert!(!r.served.await.unwrap(), "the drain timed out");
    let took = t0.elapsed();
    assert!(took >= Duration::from_millis(300) && took < Duration::from_secs(2), "{took:?}");
    assert!(r.job.is_finished());
    assert!(r.pool.is_closed());
    let cut = in_flight.await.unwrap();
    assert!(!cut.map(|a| a.starts_with("HTTP/1.1 200")).unwrap_or(false), "the hanging request got no answer");
}
