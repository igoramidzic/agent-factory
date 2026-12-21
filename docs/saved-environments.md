# Saved environments

**Default environment** lets you [start a chat and choose a repository later](workspace-chat.md#environments-and-repositories). It has no saved template, shared checkout or extra repository permissions.

A saved environment is a private template for one to five repositories. Choose a default repository, toolchain and notes. Each new chat checks access and resolves current commits. PostgreSQL keeps your conversation and saved draft. The first shell command starts a workspace.

## Start with a project

1. Open **Default environment → Create environment** in a new chat. Search by name or filter by account. Select the storefront, API and design system, for example. The picker keeps its size and shows a count. **Get started** opens a read-only setup chat. **Manual setup** opens the editor directly without a model call.
2. The setup agent reads the pinned repositories and proposes a project type and setup notes. Tell it about a required SDK, a subdirectory or an unusual test command. Check its recommendations against the project documentation. The setup chat cannot run commands, make edits or publish changes.
3. Use **Edit environment** above the message box to show the environment panel. Choose a name and default working repository. Use **Automatic** for mixed languages or choose an explicit runtime. Your edits take precedence over later suggestions. **Use latest suggestions** replaces the edited profile and notes. Notes guide future chats. Keep secrets out of them.
4. Review the repository list, including short commit IDs and the primary repository. This step is optional.
5. Once inspection finishes, choose **Save for future chats** to save the private template and select it for a new chat. The **Publishing** timer shows elapsed time for this save. Saving a template starts no job and publishes no code. The manual editor calls this action **Save and use**.

## Review access and commits

Check the pinned repositories before saving. Newly added repositories have no setup pin. To have the setup agent inspect them, start another setup chat with the complete selection. The template saves repository identities. Each new chat resolves fresh revisions, so check the pins again if a specific commit matters.

Network access depends on the deployment. Older saved dependency choices no longer restrict downloads. Ask the operator about network policy before running repository setup or sharing private package names with registries.

## Work across repositories

You can ask about another repository without changing the environment. For example, “Compare the checkout form with the validation rules in shared-ui.” Chat can search your catalog and connected accounts and read committed files in up to five additional repositories per turn. The selected repositories stay pinned. Extra repositories are read-only and do not appear in the command checkout.

In a new chat, open **Default environment** or the selected environment name. Search by environment or repository, then click a result or use the arrow keys and Enter. Press Escape to keep your current selection. **Manage environments** opens the full list for editing.

1. Before sending, reopen the saved environment and select **Edit targets**. Under **Work in**, pick the primary repository. Under **Also edit**, check additional writable targets. Unchecked repositories provide read-only source context. The service rejects the whole launch if capacity or access checks fail.
2. Send your message directly. A question that only reads source needs no checkout. With shell access, review setup progress and exit codes under command details.
3. Ask for a multi-repository edit, such as “Update checkout and the API to accept an optional purchase order number. Run focused tests in each project.” Use the repository switcher in the header to move between linked chats.
4. Inspect **Changes** in each chat. Sibling chats see the original revisions. Test the combined changes before merging.
5. Review each target's changes and checks individually. **Create MR** or **Create PR** authorizes publication of that saved change. Plain Git uses a preview and a separate branch push confirmation. Check the host's CI after publishing.

Use **Edit** in the environment list to change a template. Saving creates a new version. Reload a stale editor before saving. **Delete** removes the saved choice. Existing chats retain their launch settings and drafts, subject to current authorization.

## Workspace identity and routing

| Concept            | What it controls                                                                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Optional project   | A legacy folder association. Existing API clients can keep using it.                                                   |
| Environment        | A versioned setup. History uses its ID for grouping and a current or saved name for display.                           |
| Execution target   | `managed` selects the service's execution pool. `AF_PROFILE` still sets deployment defaults.                           |
| Workspace strategy | `isolated` uses a pinned checkout and saved draft per chat.                                                            |
| Workspace          | The chat ID, repository identities and pins, effective access and active draft. Each writable target has its own chat. |

The [workspace provider](../packages/core/src/pipeline/chat-workspace.ts) opens one view per attempt. Reads and search see the pinned revision with the same overlay used for diff, editing and checks. Before a command enters the queue the provider checks the revision and draft ID and digest. The database rechecks the active draft and authorization under the lease. Baseline comparison is an explicit operation against the base. Read-only sources retain independent commit pins.

Migration [0033](../packages/db/migrations/0033_workspace_route.sql) records the route on existing and new chats. A managed workspace belongs to the service. The route alone guarantees no security boundary. Check `chat.unisolatedCommands` for a [development process shell](cloud-run.md#temporary-dev-shell-commands).

## What stays alive

The [workspace manager](../packages/core/src/pipeline/chat-workspaces.ts) creates a pinned checkout on demand. The service runs setup once and applies the saved draft. Subsequent commands can reuse installations and build results. Each chat has a separate checkout, including linked chats that share a template.

The service removes idle checkouts after `AF_CHAT_WORKSPACE_IDLE_MINUTES` (default 30) and evicts least recently used idle workspaces when `AF_CHAT_WORKSPACES` (default 8) is reached. A service restart or interruption can also end a workspace. Rebuilding restores the commit and saved draft. It cannot restore ignored files, unsaved binary changes or local caches.

## Local setup

Use Node 24, the pinned pnpm version and a running Podman machine. From a configured checkout, build all three approved profiles once, or append individual names such as `node python`.

```sh
pnpm install --frozen-lockfile
pnpm environments:build
```

The build uses only `deploy/profiles` as context. Set `AF_SANDBOX_RUNTIME=docker` in the shell to build with Docker. The local API discovers the built tags at startup and resolves their local image IDs. Restart it after rebuilding. Explicit operator image settings override discovery. Existing application settings, secrets and team catalogs stay separate.

Enable the local profile with `AF_PROFILE=local`. Use `AF_SCM_GIT_MODE=read-only` until you have an authorized publication target. `pnpm dev` normally applies pending migrations. With automatic migration disabled, run `pnpm db:migrate` against the intended database before startup.

## Tools and dependencies

[Image selection and setup](environments.md) describe supported profiles, automatic detection and package installation. An unavailable dependency or failed setup step appears in the first command's output. Review that output before interpreting a check result.
