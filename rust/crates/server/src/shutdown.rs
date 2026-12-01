//! Graceful stop (`src/lib/shutdown.ts` + Next's own SIGTERM handler): on SIGTERM or SIGINT the listener stops
//! accepting connections and no new background run starts; the in-flight requests get up to `DRAIN` to finish, then
//! the job runs in progress up to `SETTLE` more; what is left is aborted, the database pool is closed, and `main`
//! returns, so the process exits 0 within about 17 s, under systemd's `TimeoutStopSec=20`.

use std::future::Future;
use std::time::Duration;

use axum::Router;
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

/// How long the in-flight requests may take once the stop signal came.
pub const DRAIN: Duration = Duration::from_secs(15);
/// How long, once drained, the job runs still in progress may take (`settleMs` in `src/lib/shutdown.ts`).
pub const SETTLE: Duration = Duration::from_secs(2);

/// Resolves on the first SIGTERM (systemd stop or restart) or SIGINT (Ctrl+C).
pub async fn signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => println!("SIGINT: stopping (draining requests, up to {} s)", DRAIN.as_secs()),
        _ = term => println!("SIGTERM: stopping (draining requests, up to {} s)", DRAIN.as_secs()),
    }
}

/// Serves `app` until `stop` resolves; then marks the process as stopping (`platform::shutdown`: the job loops start no
/// new run, a broadcast stops between two copies), drains the requests for at most `drain`, gives the job runs still in
/// progress up to `settle` more (as Node does once Next has drained), aborts what is left and closes `pool`. Returns
/// `false` when the drain timed out (the remaining connections are dropped).
pub async fn serve_until(
    listener: TcpListener,
    app: Router,
    stop: impl Future<Output = ()> + Send + 'static,
    drain: Duration,
    settle: Duration,
    jobs: Vec<JoinHandle<()>>,
    pool: sqlx::PgPool,
) -> bool {
    let (stopped_tx, stopped_rx) = tokio::sync::oneshot::channel::<()>();
    let server = axum::serve(listener, app).with_graceful_shutdown(async move {
        stop.await;
        platform::shutdown::begin();
        let _ = stopped_tx.send(());
    });
    let server = tokio::spawn(async move { server.await });
    tokio::pin!(server);
    // Serve until the signal; then the drain clock starts.
    let drained = tokio::select! {
        res = &mut server => { report(res); true }
        _ = stopped_rx => {
            match tokio::time::timeout(drain, &mut server).await {
                Ok(res) => { report(res); true }
                Err(_) => {
                    eprintln!("still draining after {} s: stopping anyway", drain.as_secs());
                    server.abort();
                    false
                }
            }
        }
    };
    // A loop waiting between two runs has already ended; one in the middle of a run ends when the run does.
    let deadline = tokio::time::Instant::now() + settle;
    for mut job in jobs {
        if tokio::time::timeout_at(deadline, &mut job).await.is_err() {
            eprintln!("a background job is still running after the drain: stopped");
            job.abort();
        }
    }
    pool.close().await;
    drained
}

fn report(res: Result<std::io::Result<()>, tokio::task::JoinError>) {
    match res {
        Ok(Ok(())) => {}
        Ok(Err(e)) => eprintln!("server error {e}"),
        Err(e) => eprintln!("server task failed {e}"),
    }
}
