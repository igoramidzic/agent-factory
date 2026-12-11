# Agent Factory

## Git workflow

- This is the `keybank` branch: the local edition (Podman or Docker, an agent CLI, plain git). Commit directly on `keybank`. Do not create feature branches.
- Never merge `keybank` into `main`, and never push it to `main`: it removes what `main` deploys.
- Push straight to `origin keybank` when done. Do not open pull requests.
- Run `pnpm check` before pushing.
