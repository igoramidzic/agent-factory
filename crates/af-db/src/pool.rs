use std::str::FromStr;

use tokio_postgres::{Client, Config, NoTls};
use url::Url;

use crate::DbError;

/// Where the password comes from (`AF_DB_AUTH`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum DbAuth {
    /// The database URL holds it, as usual.
    #[default]
    Password,
    /// Cloud SQL IAM authentication with the service account's access token.
    GcpIam,
}

/// How to connect, from the factory's environment (`AF_DB_*`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PoolOptions {
    pub auth: DbAuth,
    /// The schema every connection works in instead of `public` (`AF_DB_SCHEMA`).
    pub schema: Option<String>,
    /// With `gcp-iam`: replace the same parts of the URL.
    pub host: Option<String>,
    pub user: Option<String>,
    pub database: Option<String>,
}

/// The parts of a database URL, for a connection whose password is not in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DatabaseUrlParts {
    pub user: String,
    pub host: String,
    pub port: u16,
    pub database: String,
}

/// Lower-case letters, digits and underscores, not starting with a digit.
pub(crate) fn is_schema_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|first| first.is_ascii_lowercase() || first == '_')
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// Splits a database URL. A `host` parameter wins over the URL's own host, which is
/// how a Unix socket directory is written:
/// `postgres://user@localhost/db?host=/cloudsql/project:region:instance`.
pub fn parse_database_url(database_url: &str) -> Result<DatabaseUrlParts, DbError> {
    let url = Url::parse(database_url)
        .map_err(|_| DbError::Config("DATABASE_URL is not a URL.".into()))?;
    let user = percent_decode(url.username());
    let database = percent_decode(url.path().trim_start_matches('/'));
    if user.is_empty() || database.is_empty() {
        return Err(DbError::Config(
            "DATABASE_URL needs a user and a database name: postgres://user@host/database".into(),
        ));
    }
    let host = url
        .query_pairs()
        .find(|(key, _)| key == "host")
        .map(|(_, value)| value.into_owned())
        .or_else(|| {
            url.host_str()
                .map(percent_decode)
                .filter(|host| !host.is_empty())
        })
        .unwrap_or_else(|| "localhost".into());
    Ok(DatabaseUrlParts {
        user,
        host,
        port: url.port().unwrap_or(5432),
        database,
    })
}

fn percent_decode(text: &str) -> String {
    percent_encoding::percent_decode_str(text)
        .decode_utf8_lossy()
        .into_owned()
}

/// The connection settings for a database URL and the factory's options.
pub fn connect_config(database_url: &str, options: &PoolOptions) -> Result<Config, DbError> {
    if let Some(schema) = &options.schema
        && !is_schema_name(schema)
    {
        return Err(DbError::Config(format!(
            "\"{schema}\" is not a usable schema name: lower-case letters, digits and underscores, not starting with a digit."
        )));
    }
    let given = [&options.host, &options.user, &options.database]
        .iter()
        .any(|part| part.as_deref().is_some_and(|value| !value.is_empty()));
    let mut config = match options.auth {
        DbAuth::Password => {
            if given {
                return Err(DbError::Config(
                    "AF_DB_HOST, AF_DB_USER and AF_DB_NAME are for AF_DB_AUTH=gcp-iam. With a password, put them in DATABASE_URL.".into(),
                ));
            }
            Config::from_str(database_url)
                .map_err(|_| DbError::Config("DATABASE_URL is not a usable database URL.".into()))?
        }
        // The token exchange with the metadata server is ported with the API server
        // that needs it; until then the TypeScript backend serves Cloud SQL IAM.
        DbAuth::GcpIam => {
            return Err(DbError::Config(
                "AF_DB_AUTH=gcp-iam is not supported by the Rust backend yet; use the TypeScript API.".into(),
            ));
        }
    };
    if let Some(schema) = &options.schema {
        // A startup parameter, so it holds for every connection without a query of its own.
        config.options(format!("-c search_path={schema}"));
    }
    Ok(config)
}

/// One connection, driven on a background task until the client is dropped.
pub async fn connect(database_url: &str, options: &PoolOptions) -> Result<Client, DbError> {
    let (client, connection) = connect_config(database_url, options)?
        .connect(NoTls)
        .await?;
    tokio::spawn(async move {
        // The client sees the failure on its next query; nothing else to do here.
        let _ = connection.await;
    });
    Ok(client)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schema_names_follow_postgres_identifiers_without_quotes() {
        assert!(is_schema_name("af"));
        assert!(is_schema_name("_af_2"));
        assert!(!is_schema_name(""));
        assert!(!is_schema_name("2af"));
        assert!(!is_schema_name("Af"));
        assert!(!is_schema_name("af; drop"));
    }

    #[test]
    fn parses_url_parts_with_socket_host_parameter() {
        let parts = parse_database_url(
            "postgres://sa%40proj.iam@localhost/agent%5Ffactory?host=/cloudsql/p:r:i",
        )
        .unwrap();
        assert_eq!(
            parts,
            DatabaseUrlParts {
                user: "sa@proj.iam".into(),
                host: "/cloudsql/p:r:i".into(),
                port: 5432,
                database: "agent_factory".into(),
            }
        );
    }

    #[test]
    fn parses_url_host_and_port() {
        let parts = parse_database_url("postgres://af@db.internal:6543/af").unwrap();
        assert_eq!(parts.host, "db.internal");
        assert_eq!(parts.port, 6543);
    }

    #[test]
    fn rejects_urls_without_user_or_database() {
        for url in [
            "not a url",
            "postgres://localhost/af",
            "postgres://af@localhost/",
        ] {
            assert!(
                matches!(parse_database_url(url), Err(DbError::Config(_))),
                "{url}"
            );
        }
    }

    #[test]
    fn sets_search_path_for_schema() {
        let options = PoolOptions {
            schema: Some("factory".into()),
            ..PoolOptions::default()
        };
        let config = connect_config("postgres://af:af@localhost:5432/af", &options).unwrap();
        assert_eq!(config.get_options(), Some("-c search_path=factory"));
        assert_eq!(config.get_user(), Some("af"));
        assert_eq!(config.get_dbname(), Some("af"));
    }

    #[test]
    fn rejects_bad_schema_and_parts_without_iam() {
        let bad_schema = PoolOptions {
            schema: Some("Factory".into()),
            ..PoolOptions::default()
        };
        let err = connect_config("postgres://af@localhost/af", &bad_schema).unwrap_err();
        assert!(err.to_string().contains("not a usable schema name"));

        let parts = PoolOptions {
            host: Some("/cloudsql/x".into()),
            ..PoolOptions::default()
        };
        let err = connect_config("postgres://af@localhost/af", &parts).unwrap_err();
        assert!(err.to_string().contains("are for AF_DB_AUTH=gcp-iam"));
    }

    #[test]
    fn gcp_iam_is_reported_as_not_yet_ported() {
        let options = PoolOptions {
            auth: DbAuth::GcpIam,
            ..PoolOptions::default()
        };
        let err = connect_config("postgres://af@localhost/af", &options).unwrap_err();
        assert!(
            err.to_string()
                .contains("not supported by the Rust backend yet")
        );
    }
}
