//! PostgreSQL access for the Rust backend: connections and migrations.
//!
//! Ports `packages/db/src/pool.ts` and `packages/db/src/migrate.ts`. Both backends
//! read the same `packages/db/migrations` files and record them in the same
//! `schema_migrations` table, so either one can migrate a database the other uses.

mod error;
mod migrate;
mod pool;

pub use error::DbError;
pub use migrate::{
    SchemaDifference, applied_migrations, compare_migrations, compare_schema,
    default_migrations_dir, migrate, migration_versions,
};
pub use pool::{
    DatabaseUrlParts, DbAuth, PoolOptions, connect, connect_config, parse_database_url,
};
