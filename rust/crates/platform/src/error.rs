//! Errors of the API contract (`src/server/errors.ts`).
//!
//! An [`Error::App`] keeps its English *template* and its *vars* separately, like `AppError`: the HTTP layer
//! translates the template into the request's language before filling the placeholders (`src/server/http.ts`).

use draw_engine::ConfigError;

macro_rules! error_codes {
    ($($code:ident = $status:literal),* $(,)?) => {
        /// Error codes of the API contract, with their HTTP status.
        #[allow(non_camel_case_types, clippy::upper_case_acronyms)]
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub enum ErrorCode { $($code),* }

        impl ErrorCode {
            pub fn as_str(self) -> &'static str {
                match self { $(Self::$code => stringify!($code)),* }
            }
            pub fn status(self) -> u16 {
                match self { $(Self::$code => $status),* }
            }
            pub const ALL: &'static [ErrorCode] = &[$(Self::$code),*];
        }
    };
}

error_codes! {
    UNAUTHENTICATED = 401,
    AGE_NOT_VERIFIED = 403,
    WITHDRAWAL_WAIVER_REQUIRED = 403,
    SELF_EXCLUDED = 403,
    NOT_FOUND = 404,
    QUEST_NOT_DONE = 409,
    INVALID_QUANTITY = 400,
    CASE_UNAVAILABLE = 409,
    SPEND_LIMIT_REACHED = 409,
    IDEMPOTENCY_CONFLICT = 409,
    PURCHASE_NOT_PAID = 409,
    ALREADY_OWNED = 409,
    NOT_CRAFTABLE = 409,
    NOT_DECRAFTABLE = 409,
    INSUFFICIENT_SHARDS = 409,
    SEED_NOT_REVEALED = 409,
    INVALID_CLIENT_SEED = 400,
    INVALID_LIMIT = 400,
    CLIENT_SEED_REQUIRED = 409,
    ROTATION_BLOCKED = 409,
    INVALID_CREDENTIALS = 401,
    EMAIL_NOT_VERIFIED = 403,
    USERNAME_TAKEN = 409,
    INVALID_TOKEN = 400,
    RATE_LIMITED = 429,
    WEAK_PASSWORD = 400,
    CONSENT_REQUIRED = 400,
    FORBIDDEN_ORIGIN = 403,
    MAIL_UNAVAILABLE = 503,
    INVALID_IMAGE = 400,
    INVALID_INPUT = 400,
    CREATOR_REQUIRED = 403,
    HANDLE_TAKEN = 409,
    SERIES_LOCKED = 409,
    SERIES_NOT_READY = 409,
    KYC_REQUIRED = 403,
    INVALID_PRICE = 400,
    OWN_CASE = 409,
    PAYMENT_PROVIDER_UNAVAILABLE = 503,
    FORBIDDEN = 403,
    ACCOUNT_BANNED = 403,
    ALREADY_REPORTED = 409,
    ACCESS_NOT_GRANTED = 403,
    TEST_BUDGET_INSUFFICIENT = 402,
    BUDGET_REQUEST_PENDING = 409,
    BUDGET_REQUEST_DECIDED = 409,
    PLAN_UNAVAILABLE = 409,
    ALREADY_SUBSCRIBED = 409,
    NO_CREDITS = 409,
    FEATURE_DISABLED = 503,
    TRADING_OPT_IN_REQUIRED = 403,
    TRADE_UNAVAILABLE = 409,
    INVITE_REQUIRED = 403,
    BROADCAST_IN_PROGRESS = 409,
    KYC_PROVIDER_UNAVAILABLE = 503,
    KYC_ALREADY_VERIFIED = 409,
    INVALID_SIGNATURE = 401,
    AGE_PROVIDER_UNAVAILABLE = 503,
    AGE_ALREADY_VERIFIED = 409,
    VERIFICATION_BUDGET_REACHED = 503,
    RELEASE_KEY_UNAVAILABLE = 503,
    RELEASE_UNREADABLE = 500,
    STORAGE_QUOTA_REACHED = 409,
    PAYLOAD_TOO_LARGE = 413,
    INVALID_JSON = 400,
    TWO_FACTOR_REQUIRED = 403,
    INVALID_CODE = 400,
    TWO_FACTOR_UNAVAILABLE = 503,
    REAUTHENTICATION_REQUIRED = 403,
}

/// `{placeholder}` values of a message template, in insertion order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Vars(pub Vec<(String, String)>);

impl Vars {
    pub fn new() -> Self {
        Self(Vec::new())
    }
    pub fn with(mut self, key: &str, value: impl ToString) -> Self {
        self.0.push((key.to_string(), value.to_string()));
        self
    }
    pub fn get(&self, key: &str) -> Option<&str> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }
}

/// `vars! { "max" => 500, "min" => 10 }`
#[macro_export]
macro_rules! vars {
    ($($k:literal => $v:expr),* $(,)?) => { $crate::error::Vars::new()$(.with($k, $v))* };
}

/// One problem of a request body (the equivalent of a zod issue).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Issue {
    pub path: Vec<String>,
    pub message: String,
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// Expected refusal shown to the user (`AppError`).
    #[error("{}: {}", code.as_str(), crate::i18n::interpolate(template, vars))]
    App { code: ErrorCode, template: String, vars: Vars },
    /// The request body does not match the route's schema (`ZodError` → 400 `INVALID_BODY`).
    #[error("INVALID_BODY: {0:?}")]
    InvalidBody(Vec<Issue>),
    #[error(transparent)]
    Db(#[from] sqlx::Error),
    /// A JSON column that does not validate: a data bug, never the user's fault (the Node service lets zod throw).
    #[error(transparent)]
    Config(#[from] ConfigError),
    /// Anything else unexpected: 500 `INTERNAL` (an uncaught exception in Node).
    #[error("{0}")]
    Internal(String),
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

impl Error {
    /// `new AppError(code)`: the code is its own message.
    pub fn app(code: ErrorCode) -> Self {
        Self::App { code, template: code.as_str().to_string(), vars: Vars::new() }
    }

    /// `new AppError(code, "English template")`.
    pub fn msg(code: ErrorCode, template: impl Into<String>) -> Self {
        Self::App { code, template: template.into(), vars: Vars::new() }
    }

    /// Alias of [`Error::msg`].
    pub fn with_message(code: ErrorCode, template: impl Into<String>) -> Self {
        Self::msg(code, template)
    }

    /// `new AppError(code, "Limit is {max} €.", { max: 500 })`.
    pub fn with_vars(code: ErrorCode, template: impl Into<String>, vars: Vars) -> Self {
        Self::App { code, template: template.into(), vars }
    }

    /// A single-issue `INVALID_BODY`.
    pub fn invalid(path: &[&str], message: impl Into<String>) -> Self {
        Self::InvalidBody(vec![Issue { path: path.iter().map(|p| p.to_string()).collect(), message: message.into() }])
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::Internal(message.into())
    }

    pub fn code(&self) -> Option<ErrorCode> {
        match self {
            Self::App { code, .. } => Some(*code),
            _ => None,
        }
    }

    /// The English message (`AppError.message`).
    pub fn message(&self) -> String {
        match self {
            Self::App { template, vars, .. } => crate::i18n::interpolate(template, vars),
            other => other.to_string(),
        }
    }

    /// Unique constraint violation (Prisma's P2002).
    pub fn is_unique_violation(&self) -> bool {
        crate::db::is_unique_violation(self)
    }
}
