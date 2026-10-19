//! Referrals (`src/lib/referral.ts`): a member shares their link (/?ref=CODE); every account created through it earns them
//! referral credits once its email address is verified.

/// Credits earned per referred account.
pub const REFERRAL_CREDITS: i32 = 1;
/// Referred accounts that earn credits, per referrer.
pub const MAX_REWARDED_REFERRALS: i64 = 50;
/// No 0/O or 1/I/L: the code may be read aloud or typed by hand.
pub const ALPHABET: &str = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
pub const REFERRAL_CODE_LENGTH: usize = 8;

/// `newReferralCode(random)`: one letter of the alphabet per random byte (`byte % 31`).
pub fn new_referral_code_from(bytes: &[u8]) -> String {
    let alphabet = ALPHABET.as_bytes();
    bytes.iter().take(REFERRAL_CODE_LENGTH).map(|b| alphabet[usize::from(*b) % alphabet.len()] as char).collect()
}

pub fn new_referral_code() -> String {
    let mut bytes = [0u8; REFERRAL_CODE_LENGTH];
    rand::Rng::fill(&mut rand::thread_rng(), &mut bytes[..]);
    new_referral_code_from(&bytes)
}

/// `REFERRAL_CODE_RE.test(code)`.
pub fn is_referral_code(code: &str) -> bool {
    code.chars().count() == REFERRAL_CODE_LENGTH && code.chars().all(|c| ALPHABET.contains(c))
}

/// `normalizeReferralCode`: what a member typed or the link carried, in the stored form; `None` when it can't be a code.
pub fn normalize_referral_code(raw: Option<&str>) -> Option<String> {
    let code = raw.map(|r| platform::text::js_trim(r).to_uppercase()).unwrap_or_default();
    is_referral_code(&code).then_some(code)
}
