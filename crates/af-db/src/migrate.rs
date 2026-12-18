use std::collections::HashSet;
use std::path::{Path, PathBuf};

use tokio_postgres::Client;
use tokio_postgres::error::SqlState;

use crate::DbError;
use crate::pool::is_schema_name;

/// Arbitrary constant identifying "the agent-factory migrator" among advisory locks.
/// The same key as `packages/db/src/migrate.ts`, so both backends take turns.
const MIGRATION_LOCK_KEY: i64 = 7_262_410_001;

/// The migrations shared with the TypeScript backend, in the source tree.
pub fn default_migrations_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/migrations")
}

/// The versions (`NNNN_name`, the file name without `.sql`) in a directory, in order.
pub fn migration_versions(dir: &Path) -> Result<Vec<String>, DbError> {
    let mut versions = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let name = entry?.file_name();
        if let Some(version) = name.to_str().and_then(|name| name.strip_suffix(".sql")) {
            versions.push(version.to_owned());
        }
    }
    versions.sort();
    Ok(versions)
}

/// Applies every migration not yet recorded in `schema_migrations`, in file name
/// order, one transaction per file, under a session-level advisory lock so that
/// concurrent starters queue and then see the work as done. Returns the versions
/// applied by this call.
pub async fn migrate(client: &mut Client, dir: &Path) -> Result<Vec<String>, DbError> {
    let versions = migration_versions(dir)?;
    client
        .execute("SELECT pg_advisory_lock($1)", &[&MIGRATION_LOCK_KEY])
        .await?;
    let result = apply(client, dir, &versions).await;
    let unlocked = client
        .execute("SELECT pg_advisory_unlock($1)", &[&MIGRATION_LOCK_KEY])
        .await;
    let applied = result?;
    unlocked?;
    Ok(applied)
}

async fn apply(
    client: &mut Client,
    dir: &Path,
    versions: &[String],
) -> Result<Vec<String>, DbError> {
    // A connection told to work in a schema of its own (AF_DB_SCHEMA) that does
    // not exist yet has no current schema: make the one its search path names.
    let row = client
        .query_one(
            "SELECT current_schema() AS current, current_setting('search_path') AS path",
            &[],
        )
        .await?;
    let current: Option<String> = row.get("current");
    let path: String = row.get("path");
    let wanted = path
        .split(',')
        .next()
        .map(|first| first.trim().trim_start_matches('"').trim_end_matches('"'))
        .unwrap_or_default();
    if current.is_none() && is_schema_name(wanted) {
        client
            .batch_execute(&format!("CREATE SCHEMA IF NOT EXISTS {wanted}"))
            .await?;
    }
    client
        .batch_execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
               version text PRIMARY KEY,
               applied_at timestamptz NOT NULL DEFAULT now()
             )",
        )
        .await?;
    let done: HashSet<String> = client
        .query("SELECT version FROM schema_migrations", &[])
        .await?
        .iter()
        .map(|row| row.get(0))
        .collect();

    let mut applied = Vec::new();
    for version in versions.iter().filter(|version| !done.contains(*version)) {
        let sql = std::fs::read_to_string(dir.join(format!("{version}.sql")))?;
        let transaction = client.transaction().await?;
        // The simple protocol, so a file may hold several statements.
        let outcome = async {
            transaction.batch_execute(&sql).await?;
            transaction
                .execute(
                    "INSERT INTO schema_migrations (version) VALUES ($1)",
                    &[version],
                )
                .await?;
            transaction.commit().await
        }
        .await;
        // Dropping an uncommitted transaction rolls it back.
        outcome.map_err(|source| DbError::Migration {
            version: version.clone(),
            source,
        })?;
        applied.push(version.clone());
    }
    Ok(applied)
}

/// How the database's migrations differ from the ones this code comes with.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SchemaDifference {
    /// Migrations this code has and the database does not: this code is newer.
    pub missing: Vec<String>,
    /// Migrations the database has and this code does not: this code is older.
    pub unknown: Vec<String>,
}

/// The versions applied to the database, oldest first; none when it was never migrated.
pub async fn applied_migrations(client: &Client) -> Result<Vec<String>, DbError> {
    match client
        .query(
            "SELECT version FROM schema_migrations ORDER BY version",
            &[],
        )
        .await
    {
        Ok(rows) => Ok(rows.iter().map(|row| row.get(0)).collect()),
        Err(error) if error.code() == Some(&SqlState::UNDEFINED_TABLE) => Ok(Vec::new()),
        Err(error) => Err(error.into()),
    }
}

/// Compares applied migrations with the ones in `dir`.
pub fn compare_migrations(applied: &[String], dir: &Path) -> Result<SchemaDifference, DbError> {
    let own = migration_versions(dir)?;
    Ok(SchemaDifference {
        missing: own
            .iter()
            .filter(|v| !applied.contains(v))
            .cloned()
            .collect(),
        unknown: applied
            .iter()
            .filter(|v| !own.contains(v))
            .cloned()
            .collect(),
    })
}

/// Compares the database's migrations with the ones in `dir`, changing nothing:
/// for a program that uses the schema but does not own it.
pub async fn compare_schema(client: &Client, dir: &Path) -> Result<SchemaDifference, DbError> {
    compare_migrations(&applied_migrations(client).await?, dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_dir_holds_the_shared_migrations_in_order() {
        let versions = migration_versions(&default_migrations_dir()).unwrap();
        assert_eq!(versions.first().map(String::as_str), Some("0001_init"));
        let mut sorted = versions.clone();
        sorted.sort();
        assert_eq!(versions, sorted);
    }

    #[test]
    fn compares_both_directions() {
        let dir = std::env::temp_dir().join(format!("af-db-compare-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["0001_a.sql", "0002_b.sql", "notes.txt"] {
            std::fs::write(dir.join(name), "").unwrap();
        }
        let applied = vec!["0001_a".to_owned(), "0003_c".to_owned()];
        let difference = compare_migrations(&applied, &dir).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(
            difference,
            SchemaDifference {
                missing: vec!["0002_b".into()],
                unknown: vec!["0003_c".into()],
            }
        );
    }
}
