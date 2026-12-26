# Projects

A project keeps chats about the same work together, with what they share. Only a name is required. It is private to you.

| Setting      | What it does                                                                                 | When a change applies                            |
| ------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Instructions | Go to the model with every message, as your own words. They never approve an edit or a push. | Every chat in the project, from its next message |
| Repositories | Up to five that new chats read and change. Work starts in the default repository.            | New chats                                        |
| Project type | Picks the toolchain. **Automatic** checks each repository.                                   | New chats                                        |

Without repositories, a chat [finds one when it needs it](workspace-chat.md#projects-and-repositories). The same goes for chats with **No project**.

## Create a project

1. Point at **Projects** in the sidebar and choose **+**, or open **No project → New project** under the message box.
2. Name it, or leave the name empty to have your first repository fill it in. Add instructions, such as how to build and test. Keep secrets out of them.
3. Choose **Manage** beside **Repositories** to search by name or filter by account. With several, pick the **Default repository**.
4. Choose **Create project**. Saving starts no job and publishes no code.

To get suggestions, add the repositories and choose **Suggest a setup**. Boxes saves the project, then opens a chat that reads its repositories and proposes a project type and instructions. That chat cannot run commands, make edits or publish. Tell it about a required SDK, a subdirectory or an unusual test command. **Edit project** above its message box shows the settings with the suggestions filled in after your own instructions. Your edits take precedence over later suggestions, and **Use latest suggestions** brings those back. **Save project** saves them and opens a new chat in the project.

## Start, edit and delete

- **Start a chat** from the **Projects** page or a project in the sidebar, or pick the project under the message box. Search by project or repository.
- **Edit** a project from its menu on the **Projects** page, or from the project’s name under the message box of any chat in it. If someone saved it from another window first, reopen it before saving.
- **Delete** it from the same menu. Its chats stay, under **Other chats**, with the repositories and drafts they had. They get no more project instructions, except that chats started before [migration 0045](../packages/db/migrations/0045_projects.sql) go back to the notes they were launched with.

## Suggestions from your open requests

Pick a project under **New chat** to see what your open pull or merge requests in its repositories need. Suggestions are about failing checks and review comments. Approvals, status bots and remarks that ask for nothing lead to none.

- **Choose a suggestion** to start a chat about it. Point at one first to read why it is there. The number beside it opens the request on the host. The chat’s first message shows the same reason, with the comment or failed check it is about, and the agent works from both. The chat opens at once. It then checks the request on the host, and says so when nothing is left to do.
- **A fix** goes to the same request as a new commit, as soon as the change is made and its checks pass. Choosing the suggestion asks for that, and the first message says so. To look at the change before, send a message such as “Don’t push yet” while the agent works. Then a button waits under the answer.
- **A reply** is for a comment that needs an answer and no change: the reviewer is mistaken, asked something or should know why the code is the way it is. The chat checks the code, explains its reasoning and ends its answer with the exact text. For a fix, the agent pushes first and then ends the same answer with the replies that tell of it. Nothing is posted until you say so. **Send now** sends that message for you, and typing “send it” does the same. The agent then posts the reply from your account and answers with the link. Ask for other words to get a new text.
- **Dismiss** a suggestion with the ✕ beside it. It comes back only when something new happens, such as another comment or a failure on a newer commit. Suggestions disappear on their own once the check passes, the discussion is resolved or the request closes.

Boxes looks every two minutes, unless the operator [changed that](workspace-chat.md#choose-the-deployment-settings). A model reads only what is new since the last look. Your other projects are looked at too, so their suggestions are there when you switch. After seven days without a project picked under **New chat**, it pauses until you pick one again.

These requests are left out:

- Requests that someone else opened.
- Requests from a fork.
- Merge conflicts, when nothing else is wrong.
- On GitHub, comments from people without a connection to the repository.

Suggestions need GitHub through the local CLI, or GitLab as yourself: with your own sign-in, or with your token on your own machine. The repository must accept changes from chats.

## Review access and commits

A setup chat reads the repositories at the commits it started with. To have it inspect ones you added later, choose **Suggest a setup** again. A project saves which repositories it holds, not their commits. Each new chat checks access and resolves current ones.

Network access depends on the deployment. Older saved dependency choices no longer restrict downloads. Ask the operator about network policy before running repository setup or sharing private package names with registries.

## Work across repositories

You can ask about another repository without changing the project. For example, “Compare the checkout form with the validation rules in shared-ui.” Chat can search your catalog and connected accounts and read committed files in up to five additional repositories per turn. The selected repositories stay pinned. Repositories found this way are read-only and do not appear in the command checkout.

A project can hold several repositories, and a chat in it can change every one you have write access to. It works in one at a time. Each keeps its own private draft.

1. Send your message directly, such as “Update checkout and the API to accept an optional purchase order number. Run focused tests in each.” The assistant moves between the repositories as the work needs, up to ten times per turn. Commands run in the repository it works in, and start in a new checkout after a move.
2. To choose where a chat starts, open the project’s name under the message box and select **Start in**. A project’s default repository comes first.
3. Inspect **Changes**. When the chat changed more than one repository, choose between them at the top. While working in one repository, the assistant reads the others with their saved drafts applied. Commands do not see those drafts, so test the combined changes before merging.
4. Publish each repository’s changes on their own. **Create MR** or **Create PR** beside a repository in the chat’s details authorizes publication of that saved change. With plain Git, **Push branch** pushes it to a new branch. One publication runs at a time. Check the host's CI after publishing.

A repository marked read-only in the catalog stays read-only. So do the others while the assistant only answers a question, or fixes a review. Unfinished edits, such as after an interruption, have to be resumed or discarded before the work can move.

## Workspace identity and routing

| Concept            | What it controls                                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Project            | What its chats share. See the [project API](workspace-api.md#projects). Older clients read those with repositories as saved environments. |
| Execution target   | `managed` selects the service's execution pool. `AF_PROFILE` still sets deployment defaults.                                              |
| Workspace strategy | `isolated` uses a pinned checkout and a saved draft per repository.                                                                       |
| Workspace          | The chat ID, repository identities and pins, effective access and active draft. Each repository has its own draft.                        |

The [workspace provider](../packages/core/src/pipeline/chat-workspace.ts) opens one view per attempt. Reads and search see the pinned revision with the same overlay used for diff, editing and checks. Before a command enters the queue the provider checks the revision and draft ID and digest. The database rechecks the active draft and authorization under the lease. Baseline comparison is an explicit operation against the base. The other repositories keep their own commit pins and drafts. A [move](../packages/core/src/pipeline/working-repository.ts) makes one of them the working repository and leaves the previous one in its place, at the commit its draft was made on.

Migration [0033](../packages/db/migrations/0033_workspace_route.sql) records the route on existing and new chats. A managed workspace belongs to the service. The route alone guarantees no security boundary. Check `chat.unisolatedCommands` for a [development process shell](cloud-run.md#temporary-dev-shell-commands).

## What stays alive

The [workspace manager](../packages/core/src/pipeline/chat-workspaces.ts) creates a pinned checkout on demand. The service runs setup once and applies the saved draft. Subsequent commands can reuse installations and build results. Each chat has a separate checkout. Moving to another repository replaces it.

The service removes idle checkouts after `AF_CHAT_WORKSPACE_IDLE_MINUTES` (default 30) and evicts least recently used idle workspaces when `AF_CHAT_WORKSPACES` (default 8) is reached. A service restart or interruption can also end a workspace. Rebuilding restores the commit and saved draft. It cannot restore ignored files, unsaved binary changes or local caches.

## Local setup

Use Node 24, the pinned pnpm version and a running Podman machine. From a configured checkout, build all five approved profiles once, or append individual names such as `node python`.

```sh
pnpm install --frozen-lockfile
pnpm environments:build
```

The build uses only `deploy/profiles` as context. Set `AF_SANDBOX_RUNTIME=docker` in the shell to build with Docker. The local API discovers the built tags at startup and resolves their local image IDs. Restart it after rebuilding. Explicit operator image settings override discovery. Existing application settings, secrets and team catalogs stay separate.

Enable the local profile with `AF_PROFILE=local`. Use `AF_SCM_GIT_MODE=read-only` until you have an authorized publication target. `pnpm dev` normally applies pending migrations. With automatic migration disabled, run `pnpm db:migrate` against the intended database before startup.

## Tools and dependencies

[Image selection and setup](environments.md) describe supported profiles, automatic detection and package installation. An unavailable dependency or failed setup step appears in the first command's output. Review that output before interpreting a check result.
