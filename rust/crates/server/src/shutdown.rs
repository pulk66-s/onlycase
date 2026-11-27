//! Graceful stop (`src/lib/shutdown.ts` + Next's own SIGTERM handler): on SIGTERM or SIGINT the listener stops
//! accepting connections, the in-flight requests get up to `DRAIN` to finish, the periodic jobs are stopped, the
//! database pool is closed, and `main` returns, so the process exits 0 well under systemd's `TimeoutStopSec=20`.

use std::future::Future;
use std::time::Duration;

use axum::Router;
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

/// How long the in-flight requests may take once the stop signal came.
pub const DRAIN: Duration = Duration::from_secs(15);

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

/// Serves `app` until `stop` resolves, then drains for at most `drain`, stops `jobs` and closes `pool`. Returns
/// `false` when the drain timed out (the remaining connections are dropped).
pub async fn serve_until(
    listener: TcpListener,
    app: Router,
    stop: impl Future<Output = ()> + Send + 'static,
    drain: Duration,
    jobs: Vec<JoinHandle<()>>,
    pool: sqlx::PgPool,
) -> bool {
    let (stopped_tx, stopped_rx) = tokio::sync::oneshot::channel::<()>();
    let server = axum::serve(listener, app).with_graceful_shutdown(async move {
        stop.await;
        let _ = stopped_tx.send(());
    });
    let server = tokio::spawn(async move { server.await });
    tokio::pin!(server);
    // Serve until the signal; then the drain clock starts.
    let drained = tokio::select! {
        res = &mut server => { report(res); true }
        _ = stopped_rx => {
            for job in &jobs { job.abort(); }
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
    for job in jobs {
        job.abort();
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
