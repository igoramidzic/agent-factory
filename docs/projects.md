# Projects

A project keeps chats about the same work together, with what they share. Only a name is required. It is private to you.

| Setting      | What it does                                                                                 | When a change applies                            |
| ------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Instructions | Go to the model with every message, as your own words. They never approve an edit or a push. | Every chat in the project, from its next message |
| Repositories | Up to five that new chats read and change. None comes before the others.                     | New chats                                        |
| Project type | Picks the [toolchain](environments.md). **Automatic** checks each repository.                | New chats                                        |

Without repositories, a chat [finds one when it needs it](workspace-chat.md#projects-and-repositories). The same goes for chats with **No project**.

## Create a project

1. Point at **Projects** in the sidebar and choose **+**, or open **No project → New project** under the message box.
2. Name it, or leave the name empty to have your first repository fill it in. Add instructions, such as how to build and test. Keep secrets out of them.
3. Choose **Manage** beside **Repositories** to search by name or filter by account.
4. Choose **Create project**. Saving starts nothing and publishes no code.

To get suggestions, add the repositories and choose **Suggest a setup**. Boxes saves the project, then opens a chat that reads its repositories and proposes a project type and instructions. That chat cannot run commands, make edits or publish. Tell it about a required SDK, a subdirectory or an unusual test command. **Edit project** above its message box shows the settings with the suggestions filled in after your own instructions. Your edits take precedence over later suggestions, and **Use latest suggestions** brings those back. **Save project** saves them and opens a new chat in the project.

A setup chat reads the repositories at the commits it started with. To have it look at ones you added later, choose **Suggest a setup** again.

## Start, edit and delete

- **Start a chat** from the **Projects** page or a project in the sidebar, or pick the project under the message box. Search by project or repository. Each new chat checks your access and takes the current commit of the default branch, or of [the branch you pick](workspace-chat.md#choose-a-branch).
- **Edit** a project from its menu on the **Projects** page, or from the project’s name under the message box of any chat in it. If you saved it from another window first, reopen it before saving.
- **Delete** it from the same menu. Its chats stay, under **Other chats**, with the repositories and drafts they had, but without its instructions.

## Suggestions from your open requests

Pick a project under **New chat** to see what your open pull or merge requests in its repositories need. Suggestions are about failing checks and review comments. Approvals, status bots and remarks that ask for nothing lead to none.

- **Choose a suggestion** to start a chat about it. Point at one first to read why it is there. The number beside it opens the request on the host. The chat’s first message shows the same reason, with the comment or failed check it is about, and the agent works from both. The chat opens at once. It then checks the request on the host, and says so when nothing is left to do.
- **A fix** goes to the same request as a new commit once the agent has made and checked it. Choosing the suggestion asks for that, and the first message says so, unless the operator has every push wait for a button. To look at the change before, send a message such as “Don’t push yet” while the agent works. Then a button waits under the answer.
- **A reply** is for a comment that needs an answer and no change: the reviewer is mistaken, asked something or should know why the code is the way it is. The chat checks the code, explains its reasoning and ends its answer with the exact text. For a fix, the agent pushes first and ends the same answer with the replies that tell of it. Nothing is posted until you say so. **Send now** sends that message for you, and typing “send it” does the same. The agent then posts the reply from your account and answers with the link. Ask for other words to get a new text.
- **Dismiss** a suggestion with the ✕ beside it. It comes back only when something new happens, such as another comment or a failure on a newer commit. Suggestions disappear on their own once the check passes, the discussion is resolved or the request closes.

Boxes looks every two minutes, unless the operator [changed that](workspace-chat.md#choose-the-deployment-settings), and ten minutes after a look that failed. A model reads only what is new since the last look. Your other projects are looked at too, so their suggestions are there when you switch. After seven days without a project picked under **New chat**, it pauses until you pick one again.

These requests are left out:

- Requests that someone else opened, or that come from a fork.
- Requests beyond your 30 most recent open ones in a repository.
- Merge conflicts, when nothing else is wrong.
- On GitHub, comments from people without a connection to the repository.

Suggestions need GitHub through the local CLI, or GitLab as yourself: with your own sign-in, or with your token on your own machine. The repository must accept changes from chats.

## Work across repositories

You can ask about another repository without changing the project. For example, “Compare the checkout form with the validation rules in shared-ui.” Chat can search your catalog and connected accounts, and read committed files in up to five additional repositories per turn, or ten with a [codebase index](workspace-chat.md#ask-about-many-repositories). Repositories found this way are read-only, and commands do not see them.

A project can hold several repositories. A chat in it has all of them side by side, each in a folder with its name: `website`, `api`. It reads, edits and runs commands across them, and none comes before the others. Each keeps its own private draft and gets its own pull or merge request.

1. Send your message directly, such as “Update checkout and the API to accept an optional purchase order number. Run focused tests in each.” The assistant works out which repositories a message is about. Name one to be sure. Sources and changed files are named with their folder, such as `api/src/orders.ts`.
2. Have the changes tested together. A command sees the drafts of all repositories, so it can start in one and use another, such as `../api`. Your branches and CI know nothing of each other’s drafts.
3. Inspect **Changes**. When the chat changed more than one repository, choose between them at the top.
4. Publish each repository’s changes on their own. **Create MR**, **Create PR** or **Push branch** beside a repository in the chat’s details asks for that repository only. You can also ask in one message, such as “Push both”, and the assistant publishes one after the other. Check the host’s CI after publishing.

You do not need push access to have a repository changed. Without it, or where the catalog marks a repository read-only, the changes stay in the chat’s private draft: the assistant tells you so, and **Changes** says **No push access** where the button to publish would be. When you get push access to a GitLab project later, chats notice at their next message, and the same draft can be published. The catalog’s mark stays until the operator removes it. While the assistant only answers a question it changes nothing, and while it fixes a review it changes only the repository of that request. Unfinished edits, such as after an interruption, have to be resumed or discarded before it can edit that repository again. The others are not held up.

You need access to all of a chat’s repositories. When you lose one, the chat stops until you have it back or start a new chat without it.

## What stays alive

A chat’s first command creates its [workspace](../packages/core/src/pipeline/chat-workspaces.ts): a checkout of the pinned commit, with [setup](environments.md#setup) done and the saved draft applied. With several repositories it holds all of them, and each is set up before the first command that starts in its folder or names a path in it. The next commands reuse what is installed and built. Each chat has its own.

The service removes a workspace that was idle for `AF_CHAT_WORKSPACE_IDLE_MINUTES` (default 30), and the longest unused one when it needs room for more than `AF_CHAT_WORKSPACES` (default 8). A restart or interruption can end one too. The next command then builds a new one from the commit and the saved draft. Ignored files, binary changes and local caches are lost.
