//! `af-api`: migrates the database and serves the ported routes.
//! `af-api openapi` prints the OpenAPI document instead.

use af_api::config::ApiConfig;
use af_db::{connect, default_migrations_dir, migrate};

#[tokio::main]
async fn main() {
    if std::env::args().nth(1).as_deref() == Some("openapi") {
        match af_api::openapi().to_pretty_json() {
            Ok(json) => println!("{json}"),
            Err(error) => fail(&error.to_string()),
        }
        return;
    }
    if let Err(message) = serve().await {
        fail(&message);
    }
}

async fn serve() -> Result<(), String> {
    let config = ApiConfig::from_env()?;
    let mut client = connect(&config.database_url, &config.pool)
        .await
        .map_err(|error| format!("Could not connect to the database: {error}"))?;
    let dir = std::env::var_os("AF_MIGRATIONS_DIR").map_or_else(default_migrations_dir, Into::into);
    migrate(&mut client, &dir)
        .await
        .map_err(|error| error.to_string())?;
    drop(client);

    let listener = tokio::net::TcpListener::bind((config.host.as_str(), config.port))
        .await
        .map_err(|error| {
            format!(
                "Could not listen on {}:{}: {error}",
                config.host, config.port
            )
        })?;
    axum::serve(listener, af_api::app())
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .map_err(|error| error.to_string())
}

fn fail(message: &str) -> ! {
    eprintln!("{message}");
    std::process::exit(1);
}
