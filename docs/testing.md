# Testing Agent Factory

Run commands from the repository root with Node 24 and the pnpm version in `package.json`. Install with `pnpm install --frozen-lockfile`. Tests use temporary fixtures, scripted agents and local services. They do not need a developer login, a live model or a running factory.

## Pick the shortest useful run

| Goal                                   | Command                                                                                                                 |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Reproduce one regression               | `pnpm test packages/core/test/pipeline.test.ts -t "follow-up"`                                                          |
| Check one workspace                    | `pnpm --filter @af/web test`                                                                                            |
| Check the repository                   | `pnpm check`                                                                                                            |
| Check formatting, lint and types alone | `pnpm check:static`                                                                                                     |
| Measure all workspace source           | `REQUIRE_DB_TESTS=1 pnpm test:coverage` with the database below                                                         |
| Reproduce order-dependent failures     | `pnpm test <file> --sequence.shuffle.tests` then replay with `--sequence.seed=<printed-seed>` and the same shuffle flag |

A test run can pass with skipped integrations. Report what actually ran. A filter matching no tests fails. For a coverage result, run the whole suite without a file filter.

## Run the integrations

Supply a disposable PostgreSQL server whose test role can create and drop databases. Each database suite creates a randomly named database, migrates it and drops it on teardown. Use `TEST_DATABASE_URL`. Keep production credentials out of the test environment.

This example runs the full suite on a machine with Podman. The subshell uses a random loopback port and removes its own database container on exit. Replace `podman` with `docker` to use Docker.

```sh
(
  set -eu
  db=$(podman run --rm -d -p 127.0.0.1::5432 -e POSTGRES_USER=af -e POSTGRES_PASSWORD=af docker.io/library/postgres:17)
  trap 'podman stop "$db" >/dev/null' EXIT
  for attempt in $(seq 1 30); do
    if podman exec "$db" pg_isready -h 127.0.0.1 -U af -q; then break; fi
    sleep 1
  done
  export TEST_DATABASE_URL="postgres://af:af@$(podman port "$db" 5432/tcp)/postgres"
  REQUIRE_DB_TESTS=1 AF_TEST_SANDBOX_PROCESS=1 AF_TEST_SANDBOX_RUNTIME=podman pnpm test:coverage
)
```

- Without a database, `pnpm test` skips the store, API, worker and end-to-end database suites. `REQUIRE_DB_TESTS=1` turns a missing URL into an explicit failure. Coverage thresholds always apply.
- `AF_TEST_SANDBOX_PROCESS=1` runs the shared [sandbox contract](../packages/core/src/testing/sandbox-contract.ts) directly on a POSIX host in a temporary directory. Run only trusted test code on your machine.
- `AF_TEST_SANDBOX_RUNTIME=podman` or `docker` runs the same contract in temporary containers. It includes a 75-second command and uses `docker.io/library/node:24-bookworm` unless `AF_TEST_SANDBOX_IMAGE` is set. The [service tests](runners.md#automatic-test-services) also need `docker.io/library/postgres:17` and `docker.io/library/redis:7-alpine`. The runtime can pull these images on first use. Each run gets a unique factory label. Keep cleanup scoped to fixtures created by that run.

For private editing use the same disposable server and sandbox settings. `pnpm test packages/core/test/drafts.test.ts apps/api/test/drafts.test.ts apps/worker/test/execution.test.ts apps/web/test/changes-panel.test.tsx` exercises overlay validation, migration, authorization, cancellation and recovery, remote claims, real checkout and the panel. Use the full unfiltered run for coverage. The [browser trial](workspace-v1.md#verified-private-drafts) records separate live-model observations. Keep live tests on a dedicated schema and ports with private execution only.

For [explicit publication](workspace-v1.md#verified-publication), use the same database and container settings with `pnpm test apps/worker/test/publication.test.ts apps/worker/test/remote-store.test.ts apps/web/test/publication.test.tsx apps/web/test/activity.test.ts packages/core/test/publication.test.ts packages/scm-git/test/github.test.ts packages/scm-gitlab/test/gitlab.test.ts`. The worker suite uses temporary bare repositories, a scripted independent reviewer and simulated hosted requests. Inspect actual refs, parent and tree, provider call counts and the persisted event sequence. Keep all write tests on disposable fixtures.

For [private GitLab reviews](workspace-api.md#private-gitlab-reviews), use the disposable database with `pnpm test apps/api/test/reviews.test.ts apps/web/test/reviews.test.tsx packages/scm-gitlab/test/gitlab.test.ts packages/db/test/db.test.ts packages/core/test/pi.test.ts apps/web/test/changelog.test.tsx`. The [two-account fixture](../apps/api/test/review-fixture.ts) uses a controlled GitLab fetch transport, real HTTP clients and scripted Pi. The [trial record](workspace-v1.md#verified-gitlab-reviews) separates local timings from live deployment checks.

### Offline private checks

For the optional real pnpm suite use [the image build](local.md#build-an-offline-pnpm-image) with an isolated fixture containing `{"private":true,"packageManager":"pnpm@12.4.1","devDependencies":{"vitest":"5.1.2"},"scripts":{"postinstall":"exit 91","test":"vitest run"}}` as `package.json`. Generate `pnpm-lock.yaml` once with `pnpm install --lockfile-only --ignore-scripts` using that version. Keep both files. Name the prepared image `$AF_TEST_PNPM_IMAGE:ready` and build two disposable variants. Run on the same platform as the builder with the integration settings above.

```sh
export AF_TEST_PNPM_FIXTURE="$PROJECT" AF_TEST_PNPM_IMAGE=localhost/af-offline-fixture
for omit in cache store; do
  printf 'FROM %s:ready\nRUN mv /home/node/pnpm-%s /home/node/disabled\n' "$AF_TEST_PNPM_IMAGE" "$omit" |
    podman build --network none -t "$AF_TEST_PNPM_IMAGE:no-$omit" -f - "$AF_TEST_PNPM_FIXTURE"
done
export AF_TEST_PNPM_BUNDLE="$PROJECT/cache.tar.gz"
podman run --rm --network none "$AF_TEST_PNPM_IMAGE:ready" tar -C /home/node -czf - pnpm-store pnpm-cache > "$AF_TEST_PNPM_BUNDLE"
AF_TEST_TIMINGS=1 pnpm test apps/worker/test/execution.test.ts apps/worker/test/publication.test.ts packages/sandbox-docker/test/integration.test.ts --silent=false
```

The failing lifecycle script detects an unexpected install in the command copy. The fixture also verifies a real assertion failure, successful fix, reuse, replacement, lockfile invalidation, publication verification and independent setup failures. The [approved mirror](runners.md#optional-approved-pnpm-downloads) trial uses the bundle with simulated DNS and HTTPS responses. It verifies warm revocation and rejects confirmation after policy changes. No dependency downloads occur inside the boxes.

### Saved environment images

Build the [profile images](saved-environments.md) once. With the disposable test database and runtime settings above, run the offline project checks and cache tests.

```sh
pnpm environments:build
export AF_TEST_SANDBOX_RUNTIME=podman AF_TEST_ENVIRONMENT_IMAGES=1
export AF_TEST_NODE_IMAGE=localhost/af-environment-node:v1
export AF_TEST_PYTHON_IMAGE=localhost/af-environment-python:v1
export AF_TEST_DOTNET_IMAGE=localhost/af-environment-dotnet:v1
pnpm test apps/worker/test/profile-images.test.ts apps/worker/test/environment.test.ts packages/sandbox-docker/test/integration.test.ts
```

The local tests cover real container execution. The Cloud Run CLI, object storage and GitLab publication tests use simulated services. See the [acceptance checks](saved-environments.md#acceptance-and-rollback) for a separate staging rollout.

## Decide what to test

Start with the smallest real boundary that would expose a broken change. For a fix, run the regression against the original behavior and check that it fails for the expected reason. Keep the test when the fix lands.

| Change                          | Evidence to preserve                                                                                                                                                                                                                                                                               |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain rule or agent protocol   | Use a table of valid, invalid and boundary inputs. Include incomplete model output. Test decisions and persisted state with scripted agents.                                                                                                                                                       |
| Queue, migration, API or worker | Exercise the real PostgreSQL store. Check ownership, cross-user denial and retries. Use the [end-to-end suite](../apps/worker/test/e2e.test.ts) for behavior crossing components.                                                                                                                  |
| External provider               | Fake the remote boundary. Use local Git repositories, throwaway directories and the shared contracts to check effects. Never depend on public repositories staying online.                                                                                                                         |
| Web or terminal interaction     | Drive the real control. Check the visible result and outbound request, including cancellation and recovery. See [task creation](../apps/web/test/task-composer.test.tsx) and [terminal input](../apps/cli/test/prompt.test.ts). Use a real browser for layout, rendering or browser-specific APIs. |

Prefer controlled promises, fake clocks and observable conditions over fixed waits. Restore environment changes and close resources on failure. Never put credentials, developer state or a shared destructive cleanup in a fixture.

For agent-authored changes, review the test against the original request independently of the implementation. Ask which plausible defect would make it fail. Check for removed assertions, overbroad mocks and skipped suites. For a consequential rule, temporarily invert the condition locally and verify the test catches it. Restore the condition before the final run.

## Read the gate

[GitHub Actions](../.github/workflows/test.yml) runs the static checks, full suite and builds. [Vitest](../vitest.config.ts) includes unimported files under the workspace source directories. It enforces 85% lines, statements and functions, plus 80% branches. Core and the database have separate line floors of 90% and 88% respectively, each with 80% branches. Root scripts, deployment files and styles are outside this measurement.

Pull requests also require 85% coverage of changed executable lines across the diff. To reproduce with [diff-cover](https://pypi.org/project/diff-cover/) after collecting coverage, use the PR base commit with local Git history available.

```sh
pipx run --spec diff-cover==9.7.1 diff-cover coverage/lcov.info --compare-branch=origin/main --fail-under=85
```

Open `coverage/index.html` for the missed branches or read `coverage/coverage-summary.json` for per-file totals. CI keeps the reports for seven days, including LCOV and Cobertura. When a gate fails, check the environment and failed tests first. Then use uncovered lines to identify a missing behavior. Explain any remaining gap in the handoff. A percentage alone cannot establish that assertions would catch a regression.
