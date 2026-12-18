use std::fmt;

/// Why a database operation failed.
#[derive(Debug)]
pub enum DbError {
    /// The configuration cannot work; the message says what to change.
    Config(String),
    /// Reading the migrations directory failed.
    Io(std::io::Error),
    /// The server refused a statement or the connection.
    Postgres(tokio_postgres::Error),
    /// A migration file failed and was rolled back.
    Migration {
        version: String,
        source: tokio_postgres::Error,
    },
}

impl fmt::Display for DbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Config(message) => f.write_str(message),
            Self::Io(error) => write!(f, "{error}"),
            Self::Postgres(error) => write!(f, "{error}"),
            Self::Migration { version, source } => {
                write!(f, "migration {version} failed: {}", describe(source))
            }
        }
    }
}

impl std::error::Error for DbError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Config(_) => None,
            Self::Io(error) => Some(error),
            Self::Postgres(error) | Self::Migration { source: error, .. } => Some(error),
        }
    }
}

impl From<std::io::Error> for DbError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<tokio_postgres::Error> for DbError {
    fn from(error: tokio_postgres::Error) -> Self {
        Self::Postgres(error)
    }
}

/// The server's own message when there is one, like the TypeScript driver reports.
fn describe(error: &tokio_postgres::Error) -> String {
    error
        .as_db_error()
        .map_or_else(|| error.to_string(), |db| db.message().to_owned())
}
