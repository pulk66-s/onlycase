//! Background jobs of the API server (`src/instrumentation.ts`).
//!
//! - At start-up: with `SUPER_ADMIN_EMAIL` set, every other moderator account is demoted.
//! - Every 5 minutes (and once at start): subscription renewals — bill (or end) the subscriptions whose period is over.
//!   Several instances can run it.
//! - Every hour (and once at start): the demo fans check in on the demo creators' pages so their streaks stay live.
//!   Does nothing in a database without demo fans; idempotent within a day.
//! - Every 10 minutes: « Top créateurs » computed again (in memory) once 6 h (Paris) has passed; nothing right after
//!   start-up, the first request computes it.
//!
//! A failing run (error or panic) is logged and the loop goes on. `JOBS=0` turns the periodic jobs off on an instance
//! that only serves HTTP (the start-up demotion always runs: it is idempotent and instant).

use std::future::Future;
use std::time::Duration;

use platform::AppState;
use tokio::task::JoinHandle;

pub const RENEWALS_EVERY: Duration = Duration::from_secs(5 * 60);
pub const DEMO_FANS_EVERY: Duration = Duration::from_secs(60 * 60);
pub const TOP_CREATORS_EVERY: Duration = Duration::from_secs(10 * 60);

/// Start-up: demotes the other moderators when a super admin is configured; logs how many, like the Node server.
pub async fn on_startup(p: &AppState) -> usize {
    match platform::auth::demote_other_admins(p).await {
        Ok(demoted) => {
            if demoted > 0 {
                println!("SUPER_ADMIN_EMAIL is set: {demoted} other moderator account(s) demoted.");
            }
            demoted
        }
        Err(e) => {
            eprintln!("demoting other admins failed {e:?}");
            0
        }
    }
}

/// One subscription sweep; an error is logged ("subscription renewals failed").
pub async fn renewals_once(p: &AppState) -> bool {
    match engagement::subscriptions::renew_due_subscriptions(p, None).await {
        Ok(_) => true,
        Err(e) => {
            eprintln!("subscription renewals failed {e:?}");
            false
        }
    }
}

/// One demo fans check-in; an error is logged ("demo fans check-in failed").
pub async fn demo_fans_once(p: &AppState) -> bool {
    match demo::demo_fans::run_demo_fans(p, false, None).await {
        Ok(_) => true,
        Err(e) => {
            eprintln!("demo fans check-in failed {e:?}");
            false
        }
    }
}

/// One « Top créateurs » check: computes the rankings again when 6 h (Paris) has passed; an error is logged ("top creators
/// refresh failed"). Returns whether it computed.
pub async fn top_creators_once(p: &AppState) -> bool {
    match catalog::top_creators::refresh_top_creators_if_due(p).await {
        Ok(done) => done,
        Err(e) => {
            eprintln!("top creators refresh failed {e:?}");
            false
        }
    }
}

/// Runs `job` right away, then every `period` (`setInterval` + an immediate call). Each run is its own task: an error is
/// the job's business (it logs it), a panic is caught and logged, and the loop goes on either way.
pub fn every<F, Fut>(name: &'static str, period: Duration, job: F) -> JoinHandle<()>
where
    F: Fn() -> Fut + Send + 'static,
    Fut: Future + Send + 'static,
    Fut::Output: Send,
{
    tokio::spawn(async move {
        let mut ticks = tokio::time::interval(period);
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticks.tick().await;
            if let Err(e) = tokio::spawn(job()).await {
                eprintln!("{name} failed {e}");
            }
        }
    })
}

/// The periodic jobs, started (renewals every 5 minutes, demo fans every hour, « Top créateurs » every 10 minutes).
pub fn start(p: AppState) -> Vec<JoinHandle<()>> {
    let renewals = p.clone();
    let top = p.clone();
    let fans = p;
    vec![
        every("subscription renewals", RENEWALS_EVERY, move || {
            let p = renewals.clone();
            async move { renewals_once(&p).await }
        }),
        every("demo fans check-in", DEMO_FANS_EVERY, move || {
            let p = fans.clone();
            async move { demo_fans_once(&p).await }
        }),
        every("top creators refresh", TOP_CREATORS_EVERY, move || {
            let p = top.clone();
            async move { top_creators_once(&p).await }
        }),
    ]
}

/// `JOBS` unset or anything but "0": the periodic jobs run on this instance.
pub fn enabled(settings: &platform::Settings) -> bool {
    settings.var("JOBS") != Some("0")
}
