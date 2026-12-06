# Running on Fly.io

This is the always-on deployment: nothing runs on a laptop. It is separate from the GCP plan in [gcp-migration.md](gcp-migration.md) and shares its shape: a trusted control plane, and sandboxes somewhere else.

```
 app: agent-factory (default private network)        app: agent-factory-sandboxes (own network)
 +------------------+   +---------------------+      +-----------------------------------+
 | api  (always on) |   | worker (always on)  | ---> | one Machine per sandbox, created  |
 | HTTPS, SSE       |   | model + SCM secrets | API  | for a run and destroyed after it  |
 +------------------+   +---------------------+      +-----------------------------------+
            \                 /
        Managed Postgres (direct connection)
```

- **Control plane.** One Fly app with two process groups, `api` and `worker`, built from the `worker` target of `deploy/docker/Dockerfile`. [`fly.toml`](../fly.toml) defines it.
- **Sandboxes.** `packages/sandbox-fly` creates one Fly Machine (a Firecracker microVM) per sandbox through the Machines API. A Machine gets no environment, no volumes and no services. The worker's secrets never reach it.
- **Isolation between the two.** The sandbox app is created on a custom private network, so sandbox Machines cannot reach the API, the worker or the database over Fly's private networking. The worker's Fly token is scoped to the sandbox app only.

## What it costs

From Fly's pricing page in December 2026; check it before relying on these.

| Piece                                  | Size                    | Per month                                                        |
| -------------------------------------- | ----------------------- | ---------------------------------------------------------------- |
| API                                    | shared-cpu-1x, 512 MB   | about $4                                                         |
| Worker                                 | shared-cpu-1x, 1 GB     | about $7                                                         |
| Managed Postgres, Developer plan       | 256 MB, 1 GB storage    | $4                                                               |
| Sandboxes                              | performance-8x, 16 GB   | by the second while a task runs; about $265 if one ran all month |
| Standby sandbox (`AF_SANDBOX_STANDBY`) | performance-8x, stopped | storage only, well under $1                                      |

## Set it up

You need `flyctl` (`brew install flyctl`) and an account with a card on file. Run everything from the repository root. App names are global on Fly: if `agent-factory` is taken, pick another and change `app` and `AF_SANDBOX_FLY_APP` in `fly.toml` to match.

1. Sign in.

   ```sh
   fly auth login
   ```

2. Create the two apps. The sandbox app goes on a network of its own; this cannot be changed later.

   ```sh
   fly apps create agent-factory
   ```

   ```sh
   fly apps create agent-factory-sandboxes --network agent-factory-sandboxes
   ```

3. Create the database and attach it. Attaching sets the `DATABASE_URL` secret.

   ```sh
   fly mpg create --name agent-factory-db --region iad --plan dev-256
   ```

   ```sh
   fly mpg attach <CLUSTER_ID> -a agent-factory
   ```

   The worker needs a direct session connection, because it uses LISTEN/NOTIFY. The Developer plan has no pooler, so its URL is direct. On a larger plan, attach gives the pooled URL: set `DATABASE_URL` to the direct address from the cluster's Connect tab instead.

4. Give the worker a token that can manage Machines in the sandbox app and nothing else. Piping it straight into the secret means it is never shown or stored anywhere else.

   ```sh
   fly tokens create deploy -a agent-factory-sandboxes --expiry 8760h | fly secrets set -a agent-factory --stage FLY_API_TOKEN=-
   ```

5. Copy the model key and the GitHub credential from your local `.env`.

   ```sh
   grep -E '^(ANTHROPIC_API_KEY|GITHUB_TOKEN)=' .env | fly secrets import -a agent-factory --stage
   ```

6. Store the catalog. The API writes it to `/config/factory.yaml` at boot.

   ```sh
   base64 < config/factory.yaml | tr -d '\n' | fly secrets set -a agent-factory --stage AF_CATALOG=-
   ```

7. Deploy. The image is built on Fly's builders, so no local Docker is needed. `--ha=false` keeps it to one Machine per process group.

   ```sh
   fly deploy --ha=false
   ```

8. Create an API token for yourself and point the CLI at the deployment. The token goes straight from one command into the other, so it is never shown.

   ```sh
   fly ssh console -a agent-factory --process-group api -C "pnpm admin token create you@example.com" 2>/dev/null | tr -d '\r' | grep -v '^\s*$' | tail -1 | pnpm af login --url https://agent-factory.fly.dev
   ```

## Day to day

- **Deploy a change:** `fly deploy --ha=false`.
- **Change the catalog:** edit `config/factory.yaml`, repeat step 6 without `--stage`. The API restarts and syncs it.
- **Logs:** `fly logs -a agent-factory`.
- **See sandboxes:** `fly machines list -a agent-factory-sandboxes`. There should be none when no task is running. The worker removes any that are older than `AF_SANDBOX_ORPHAN_MINUTES`.
- **Run more tasks at once:** raise `AF_WORKER_CONCURRENCY`, or `fly scale count worker=2`. Workers coordinate through the database.

## How the adapter works

Fly's exec endpoint returns one buffered JSON reply, allows a command at most 600 seconds, has no per-command environment, and limits the size of requests and replies. The pipeline needs 15-minute commands, megabytes of output, binary files and an environment that exists for one command only. So the adapter does not run commands through exec directly:

- When it creates a Machine it installs a small shell script, `packages/sandbox-fly/src/helper.sh`.
- `exec` asks the script to start the command as a detached job, and waits up to 45 seconds for it in the same request. A command that finishes in that time, with small output, costs one request. Otherwise the adapter asks again until the command finishes or its timeout passes, then reads the output in pieces.
- The command, its working directory, its stdin and its environment travel on the request's stdin, base64-encoded. The environment is exported to that one process and never written down, and never appears on a command line.
- A timeout or a cancel kills the command's whole process group.
- Files are read and written in pieces through the same script. The piece size halves whenever Fly answers that a request or reply is too large.
- Requests that Fly refuses for rate (429) or that fail in transit are retried. Starting a job twice does not run it twice.

Sandbox images need `bash`, `coreutils` and `base64`. They are pulled by Fly, so they must be public or in Fly's registry. Which image a repository runs in, and how a repository's own Dockerfile is built and cached in the sandbox app's registry, is described in [environments.md](environments.md).

## Tests

The adapter runs the same contract suite as the container adapter (`@af/core/testing/sandbox-contract`), in two ways:

- Always, against a fake Machines API that really executes the helper script (`pnpm --filter @af/sandbox-fly test`).
- Against real Fly Machines when credentials are present:

  ```sh
  FLY_API_TOKEN="$(fly tokens create deploy -a agent-factory-sandboxes --expiry 1h)" AF_TEST_FLY_APP=agent-factory-sandboxes pnpm --filter @af/sandbox-fly test
  ```

## Limits to know about

- **Rate limit.** Fly allows about one request per second per Machine for each action, with short bursts of three. The adapter backs off and retries, so a burst of small tool calls is slowed rather than failed.
- **Open egress.** A sandbox can reach the internet, which dependency installs need. It cannot reach the control plane's private network. There is no egress allowlist yet.
- **Database connections.** The Developer plan allows 20. One API and one worker stay under that; a second worker may not.
- **One API Machine.** Migrations and the catalog sync run when the API starts (`AF_AUTO_MIGRATE`). With more than one API Machine, move them to a release command.
