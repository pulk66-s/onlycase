//! Background jobs of the API server (`src/instrumentation.ts`).
//!
//! - At start-up: with `SUPER_ADMIN_EMAIL` set, every other moderator account is demoted.
//! - Every 5 minutes (and once at start): subscription renewals — bill (or end) the subscriptions whose period is over.
//!   Several instances can run it.
//! - Every minute (and once at start): the broadcasts a restart cut short are finished, without mailing anyone twice.
//! - Every hour (and once at start): the demo fans check in on the demo creators' pages so their streaks stay live.
//! - Every hour (and once at start): with the flag `retainDeletedIdentity` on and no usable `IDENTITY_RETENTION_KEY`, an
//!   `[identity-retention]` error line (the journal_errors monitor check counts it).
//! - Every 10 minutes: « Top créateurs » computed again (in memory) once 6 h (Paris) has passed; nothing right after
//!   start-up, the first request computes it.
//!   Does nothing in a database without demo fans; idempotent within a day.
//!
//! A failing run (error or panic) is logged and the loop goes on. `JOBS=0` turns the periodic jobs off on an instance
//! that only serves HTTP (the start-up demotion always runs: it is idempotent and instant). Once the server is stopping
//! (`platform::shutdown`) no new run starts and the loops end; a run in progress finishes first (`server::shutdown`).

use std::future::Future;
use std::time::Duration;

use platform::AppState;
use tokio::task::JoinHandle;

pub const RENEWALS_EVERY: Duration = Duration::from_secs(5 * 60);
pub const DEMO_FANS_EVERY: Duration = Duration::from_secs(60 * 60);
pub const BROADCAST_RESUME_EVERY: Duration = Duration::from_secs(60);
/// Retention purge (docs/RETENTION.md): once a day; a dry run while the `retentionPurge` flag is off.
pub const RETENTION_EVERY: Duration = Duration::from_secs(24 * 60 * 60);
pub const TOP_CREATORS_EVERY: Duration = Duration::from_secs(10 * 60);
/// Identity of closed accounts: the key check (`reportIdentityRetentionKey`), every hour.
pub const IDENTITY_RETENTION_CHECK_EVERY: Duration = Duration::from_secs(60 * 60);

/// Start-up: demotes the other moderators when a super admin is configured; logs how many, like the Node server.
/// Also checks the model release keyring (`reportKeyring`): ids and positions only, never key material.
pub async fn on_startup(p: &AppState) -> usize {
    let keys = catalog::release_crypto::load_keyring(&p.settings);
    if let Err(e) = catalog::model_releases::report_keyring(p, &keys).await {
        eprintln!("model release key check failed {e:?}");
    }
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

/// One retention pass (a dry run while the flag is off); an error is logged ("retention purge failed").
pub async fn retention_once(p: &AppState) -> bool {
    // Erasures requested by members and deferred by a legal hold that has ended since (not a retention matter: always run).
    if let Err(e) = identity::account_deletion::complete_deferred_erasures(p).await {
        eprintln!("deferred erasures failed {e:?}");
    }
    match moderation::retention::run_daily_retention(p).await {
        Ok(_) => true,
        Err(e) => {
            eprintln!("retention purge failed {e:?}");
            false
        }
    }
}

/// One identity retention key check; an error is logged ("identity retention key check failed").
pub async fn identity_retention_check_once(p: &AppState) -> bool {
    match identity::identity_retention::report_identity_retention_key(p).await {
        Ok(_) => true,
        Err(e) => {
            eprintln!("identity retention key check failed {e:?}");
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

/// One resume of the broadcasts a restart cut short; an error is logged ("broadcast resume failed").
pub async fn broadcast_resume_once(p: &AppState) -> bool {
    match moderation::broadcasts::resume_broadcasts(p, &platform::shutdown::is_stopping).await {
        Ok(_) => true,
        Err(e) => {
            eprintln!("broadcast resume failed {e:?}");
            false
        }
    }
}

/// Runs `job` right away, then every `period` (`setInterval` + an immediate call). Each run is its own task: an error is
/// the job's business (it logs it), a panic is caught and logged, and the loop goes on either way. Once the server is
/// stopping (`platform::shutdown`) the loop ends without starting a new run; a run already started finishes first.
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
            tokio::select! {
                _ = ticks.tick() => {}
                _ = platform::shutdown::stopped() => break,
            }
            if platform::shutdown::is_stopping() {
                break;
            }
            if let Err(e) = tokio::spawn(job()).await {
                eprintln!("{name} failed {e}");
            }
        }
    })
}

/// The periodic jobs, started (renewals every 5 minutes, broadcast resume every minute, demo fans every hour, retention purge every day, identity retention key check every hour, « Top créateurs » every 10 minutes).
pub fn start(p: AppState) -> Vec<JoinHandle<()>> {
    let renewals = p.clone();
    let resume = p.clone();
    let fans = p.clone();
    let retention = p.clone();
    let identity_check = p.clone();
    let top = p;
    vec![
        every("subscription renewals", RENEWALS_EVERY, move || {
            let p = renewals.clone();
            async move { renewals_once(&p).await }
        }),
        every("broadcast resume", BROADCAST_RESUME_EVERY, move || {
            let p = resume.clone();
            async move { broadcast_resume_once(&p).await }
        }),
        every("demo fans check-in", DEMO_FANS_EVERY, move || {
            let p = fans.clone();
            async move { demo_fans_once(&p).await }
        }),
        every("retention purge", RETENTION_EVERY, move || {
            let p = retention.clone();
            async move { retention_once(&p).await }
        }),
        every("identity retention key check", IDENTITY_RETENTION_CHECK_EVERY, move || {
            let p = identity_check.clone();
            async move { identity_retention_check_once(&p).await }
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
