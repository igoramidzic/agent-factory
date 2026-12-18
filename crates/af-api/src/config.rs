//! The environment the API reads, with the defaults of `packages/core/src/config.ts`.

use af_db::{DbAuth, PoolOptions};

/// What the server needs from the environment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiConfig {
    pub host: String,
    pub port: u16,
    pub database_url: String,
    pub pool: PoolOptions,
}

impl ApiConfig {
    /// Reads the configuration through `get`, which returns a variable's value.
    /// Empty values count as unset, as they do for the TypeScript loader.
    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        let var = |name: &str| get(name).filter(|value| !value.is_empty());
        let port = match var("AF_API_PORT") {
            None => 8080,
            Some(value) => value
                .parse()
                .map_err(|_| format!("AF_API_PORT must be a port number, not \"{value}\"."))?,
        };
        let auth = match var("AF_DB_AUTH").as_deref() {
            None | Some("password") => DbAuth::Password,
            Some("gcp-iam") => DbAuth::GcpIam,
            Some(other) => {
                return Err(format!(
                    "AF_DB_AUTH must be \"password\" or \"gcp-iam\", not \"{other}\"."
                ));
            }
        };
        Ok(Self {
            host: var("AF_API_HOST").unwrap_or_else(|| "127.0.0.1".into()),
            port,
            database_url: var("DATABASE_URL")
                .unwrap_or_else(|| "postgres://af:af@localhost:5432/agent_factory".into()),
            pool: PoolOptions {
                auth,
                schema: var("AF_DB_SCHEMA"),
                host: var("AF_DB_HOST"),
                user: var("AF_DB_USER"),
                database: var("AF_DB_NAME"),
            },
        })
    }

    /// Reads the process environment.
    pub fn from_env() -> Result<Self, String> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn config(vars: &[(&str, &str)]) -> Result<ApiConfig, String> {
        let vars: HashMap<String, String> = vars
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect();
        ApiConfig::from_lookup(|name| vars.get(name).cloned())
    }

    #[test]
    fn defaults_match_the_typescript_loader() {
        let config = config(&[("AF_API_HOST", "")]).unwrap();
        assert_eq!(config.host, "127.0.0.1");
        assert_eq!(config.port, 8080);
        assert_eq!(
            config.database_url,
            "postgres://af:af@localhost:5432/agent_factory"
        );
        assert_eq!(config.pool, PoolOptions::default());
    }

    #[test]
    fn reads_overrides() {
        let config = config(&[
            ("AF_API_HOST", "0.0.0.0"),
            ("AF_API_PORT", "9000"),
            ("AF_DB_AUTH", "gcp-iam"),
            ("AF_DB_SCHEMA", "factory"),
            ("AF_DB_NAME", "af"),
        ])
        .unwrap();
        assert_eq!(config.host, "0.0.0.0");
        assert_eq!(config.port, 9000);
        assert_eq!(config.pool.auth, DbAuth::GcpIam);
        assert_eq!(config.pool.schema.as_deref(), Some("factory"));
        assert_eq!(config.pool.database.as_deref(), Some("af"));
    }

    #[test]
    fn rejects_invalid_values() {
        assert!(
            config(&[("AF_API_PORT", "http")])
                .unwrap_err()
                .contains("AF_API_PORT")
        );
        assert!(
            config(&[("AF_DB_AUTH", "magic")])
                .unwrap_err()
                .contains("AF_DB_AUTH")
        );
    }
}
