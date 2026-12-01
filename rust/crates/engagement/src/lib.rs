//! Engagement (port of `src/server/{subscriptions,streaks,referrals,quests,beta,beta-score,feature-requests}.ts`, of the
//! pure rules of `src/lib/{streak,referral,quests,beta-score}.ts`, and of the case page `GET /api/cases/{slug}`).
//!
//! Creator subscriptions (plans, subscribing, credited openings, the renewal sweep), creator streaks (goals, check-ins,
//! rewards), referrals (link, rewards, openings with referral credits), the beta space (feedback, feature requests, beta
//! score, quests and quest tree), card combat against trainers (`src/server/combat.ts`, `src/lib/combat/engine.ts`), with
//! their HTTP routes ([`http::router`]).

pub mod beta;
pub mod beta_score;
pub mod case_page;
pub mod combat;
pub mod feature_requests;
pub mod http;
pub mod quests;
pub mod referrals;
pub mod rules;
pub mod streaks;
pub mod subscriptions;
mod body;
mod util;
