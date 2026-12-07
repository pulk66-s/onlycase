//! Catalogue and creator studio (port of `src/server/creator.ts`, `creator-dashboard.ts`, `public-creators.ts`,
//! `recommendations.ts`, `storage.ts`, `kyc.ts` and the libs they use): collections, photos, rarities, drops, publication,
//! private media storage, public creator pages, recommendations, the Explorer search and favourites (`search.ts`,
//! `favourites.ts`), « Top créateurs » (`top-creators.ts`), people depicted and encrypted model releases
//! (`model-releases.ts`, `release-crypto.ts`), with their HTTP routes ([`http::router`]).

pub mod creator;
pub mod creator_dashboard;
pub mod creator_rules;
pub mod dashboard;
pub mod http;
pub mod kyc;
pub mod kyc_didit;
pub mod media;
pub mod model_releases;
pub mod opening_fx;
pub mod placeholder_art;
pub mod public_creators;
pub mod rarity;
pub mod recommendations;
pub mod release_crypto;
pub mod search;
pub mod storage;
pub mod storage_quota;
pub mod top_creators;
pub mod upload_body;
pub mod util;
pub mod video_metadata;
