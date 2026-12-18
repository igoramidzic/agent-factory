//! Migrations against a real server. Skipped without `TEST_DATABASE_URL`, like the
//! TypeScript suites; `REQUIRE_DB_TESTS` turns a missing URL into a failure.

use std::time::{SystemTime, UNIX_EPOCH};

use af_db::{
    PoolOptions, SchemaDifference, compare_schema, connect, default_migrations_dir, migrate,
    migration_versions,
};

/// Arbitrary constant identifying "creating a test database" among advisory locks,
/// shared with `packages/db/src/testing.ts`.
const CREATE_LOCK_KEY: i64 = 7_262_410_002;

fn test_database_url() -> Option<String> {
    let url = std::env::var("TEST_DATABASE_URL")
        .ok()
        .filter(|url| !url.is_empty());
    if url.is_none() && std::env::var_os("REQUIRE_DB_TESTS").is_some() {
        panic!("REQUIRE_DB_TESTS is set but TEST_DATABASE_URL is not");
    }
    url
}

struct TestDatabase {
    admin_url: String,
    name: String,
    url: String,
}

impl TestDatabase {
    async fn create(admin_url: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let name = format!("af_test_rs_{}_{nanos}", std::process::id());
        let admin = connect(admin_url, &PoolOptions::default()).await.unwrap();
        admin
            .execute("SELECT pg_advisory_lock($1)", &[&CREATE_LOCK_KEY])
            .await
            .unwrap();
        admin
            .batch_execute(&format!("CREATE DATABASE {name}"))
            .await
            .unwrap();
        let mut url = url::Url::parse(admin_url).unwrap();
        url.set_path(&format!("/{name}"));
        Self {
            admin_url: admin_url.to_owned(),
            name,
            url: url.into(),
        }
    }

    async fn drop(self) {
        let admin = connect(&self.admin_url, &PoolOptions::default())
            .await
            .unwrap();
        admin
            .batch_execute(&format!(
                "DROP DATABASE IF EXISTS {} WITH (FORCE)",
                self.name
            ))
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn migrates_fresh_database_once_and_reports_no_difference() {
    let Some(admin_url) = test_database_url() else {
        return;
    };
    let database = TestDatabase::create(&admin_url).await;
    let dir = default_migrations_dir();

    let mut client = connect(&database.url, &PoolOptions::default())
        .await
        .unwrap();
    let before = compare_schema(&client, &dir).await.unwrap();
    assert_eq!(before.missing, migration_versions(&dir).unwrap());

    let applied = migrate(&mut client, &dir).await.unwrap();
    assert_eq!(applied, migration_versions(&dir).unwrap());
    assert!(migrate(&mut client, &dir).await.unwrap().is_empty());
    assert_eq!(
        compare_schema(&client, &dir).await.unwrap(),
        SchemaDifference::default()
    );
    let tasks: i64 = client
        .query_one("SELECT count(*) FROM tasks", &[])
        .await
        .unwrap()
        .get(0);
    assert_eq!(tasks, 0);

    drop(client);
    database.drop().await;
}

#[tokio::test]
async fn creates_missing_schema_and_rolls_back_failed_migration() {
    let Some(admin_url) = test_database_url() else {
        return;
    };
    let database = TestDatabase::create(&admin_url).await;
    let dir = std::env::temp_dir().join(format!("af-db-broken-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("0001_ok.sql"), "CREATE TABLE kept (id int);").unwrap();
    std::fs::write(
        dir.join("0002_broken.sql"),
        "CREATE TABLE lost (id int); SELECT * FROM nowhere;",
    )
    .unwrap();

    let options = PoolOptions {
        schema: Some("factory".into()),
        ..PoolOptions::default()
    };
    let mut client = connect(&database.url, &options).await.unwrap();
    let error = migrate(&mut client, &dir).await.unwrap_err().to_string();
    std::fs::remove_dir_all(&dir).unwrap();
    assert!(
        error.starts_with("migration 0002_broken failed:"),
        "{error}"
    );

    let versions: Vec<String> = client
        .query("SELECT version FROM factory.schema_migrations", &[])
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(0))
        .collect();
    assert_eq!(versions, ["0001_ok"]);
    let lost: Option<String> = client
        .query_one("SELECT to_regclass('factory.lost')::text", &[])
        .await
        .unwrap()
        .get(0);
    assert_eq!(lost, None);

    drop(client);
    database.drop().await;
}
