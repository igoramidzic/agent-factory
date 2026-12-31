# Testing

Run commands from the repository root with Node 24. Tests use temporary files, databases and repositories, scripted models and simulated hosts. They need no login, no live model and no running factory.

## Pick the shortest useful run

| Goal                                     | Command                                                                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Reproduce one regression                 | `pnpm test packages/core/test/drafts.test.ts -t "replays"`                                                               |
| Check one workspace                      | `pnpm --filter @af/web test`                                                                                             |
| Check the repository                     | `pnpm check`                                                                                                             |
| Check formatting, lint and types alone   | `pnpm check:static`                                                                                                      |
| Measure all workspace source             | `REQUIRE_DB_TESTS=1 pnpm test:coverage` with the database below                                                          |
| Reproduce order-dependent failures       | `pnpm test <file> --sequence.shuffle.tests`, then replay with `--sequence.seed=<printed seed>` and the same shuffle flag |
| See whether chats work with a real model | [`pnpm chat-evaluator`](chat-evaluator.md). It uses tokens, and is not part of `pnpm check`                              |

A run can pass with skipped integrations, so report what actually ran. A file filter that matches nothing fails. A `-t` name that matches nothing passes with every test skipped, so look at the count. Coverage means something only for the whole suite, without a file filter.

## Run the integrations

Database tests need `TEST_DATABASE_URL`, a disposable PostgreSQL server whose role can create and drop databases. Every suite creates a database with a random name, migrates it and drops it at the end. Never point it at production.

This runs everything on a machine with Podman, with a database container of its own that is removed on exit. Use `docker` in place of `podman` if you have that.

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

| Setting                              | Runs                                                                                                                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TEST_DATABASE_URL`                  | The store, API and end-to-end suites. Without it they are skipped, or fail with `REQUIRE_DB_TESTS=1`                                                                                                                     |
| `AF_TEST_SANDBOX_PROCESS=1`          | The shared [sandbox contract](../packages/core/src/testing/sandbox-contract.ts) directly on this machine, in a temporary directory                                                                                       |
| `AF_TEST_SANDBOX_RUNTIME`            | `podman` or `docker`: the contract in temporary containers of `node:24-bookworm`, or of `AF_TEST_SANDBOX_IMAGE`. One command takes 75 seconds                                                                            |
| `AF_TEST_SANDBOX_CLOUD_RUN_TEMPLATE` | The contract in real Cloud Run sandboxes. It works only inside a Cloud Run container with the sandbox launcher, from [an image that holds the test dependencies](../packages/sandbox-cloud-run/test/integration.test.ts) |

If several runs share one PostgreSQL, its connection limit can fail them with "too many clients already". Run fewer files at once with `--maxWorkers=4`.

## Write a test

Start with the smallest real boundary that would expose the change. For a fix, first see the test fail against the old behavior, for the expected reason.

| Change                             | Evidence                                                                                                                                                                                                                                      |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain rule or agent protocol      | A table of valid, invalid and boundary inputs, incomplete model output included. Check decisions and saved state with a scripted model                                                                                                        |
| Queue, migration, API or chat work | The real PostgreSQL store. Check ownership, denial for other people and retries. [The end-to-end suite](../apps/api/test/chat-work.test.ts) is for behavior that crosses components                                                           |
| External provider                  | A simulated remote with local Git repositories and the shared contracts. Never depend on a public repository                                                                                                                                  |
| Prompt or tool                     | What the model was sent and what its calls did, never the wording for its own sake. [The repository suite](../packages/core/test/repository.test.ts) shows how. Then hold [test chats](chat-evaluator.md) with a real model, before and after |
| Web                                | The real control, the visible result and the request it sent, with cancelling and recovery. See [the composer](../apps/web/test/task-composer.test.tsx). Use a real browser for layout and browser APIs                                       |

These helpers save most of the setup.

- **`@af/core/testing`**: `ScriptedModel` plays the model, turn by turn, and records its requests. `promptOf` and `messageOf` read them. `createGitFixture` makes a repository.
- **`@af/db/testing`**: `createTestDatabase` makes a migrated database. Its `setTask` and `addEvent` put a chat in a state that would take long to reach.
- **`apps/api/test`**: fixtures for [publishing](../apps/api/test/publication-fixture.ts) to a bare repository, for [two people in GitLab reviews](../apps/api/test/review-fixture.ts) and for [OIDC](../apps/api/test/oidc-fixture.ts).
- **`apps/web/test`**: `renderPage` shows a page with a simulated client.

Wait for a condition, a promise you control or a fake clock, not for a fixed time. Restore the environment and close what you opened, also on failure. Keep credentials and personal state out of fixtures.

When an agent wrote the change, judge its tests against the original request, not against the code. Ask which likely defect would make each one fail, and look for removed assertions, broad mocks and skipped suites. For a rule that matters, invert its condition for a moment and see the test fail.

## Read the gate

[GitHub Actions](../.github/workflows/test.yml) runs the static checks, the whole suite with coverage and the web build. [Vitest](../vitest.config.ts) counts every source file of the workspaces, also those no test imports. It requires 85% of lines, statements and functions and 80% of branches, 90% of lines in `packages/core` and 88% in `packages/db`. Scripts, deployment files and styles are not measured.

A pull request must also cover 85% of the executable lines it changes. [diff-cover](https://pypi.org/project/diff-cover/) reproduces that after a coverage run:

```sh
pipx run --spec diff-cover==9.7.1 diff-cover coverage/lcov.info --compare-branch=origin/main --fail-under=85
```

`coverage/index.html` shows the missed lines and branches, and CI keeps the reports for seven days. When the gate fails, look at the environment and the failed tests first, then at which behavior the uncovered lines stand for. Explain a gap that stays. A percentage does not show that a test would catch a defect.
