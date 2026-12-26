# Coding in chat

The API runs the conversation as soon as you send a message. You can ask a question without selecting a repository. The web app, CLI, MCP server and Jira intake use the same conversation service. A separate worker, dispatcher and per-task job are no longer required.

Open **New chat** and type a question or request at the bottom of the screen. Press Enter to send or Shift+Enter for another line. Find past chats in the sidebar or search for them with ⌘K or Ctrl+K.

## Projects and repositories

Leave **No project** selected and ask a question such as “Which repository calculates delivery fees?” You can also chat without mentioning code. Boxes can search your catalog and connected repositories, then inspect committed files in up to five repositories per turn. Search results can be partial. Browsing starts no box and leaves your working repository unset.

For a direct request such as “Add a unit test to billing-api”, the model can select a repository from your current message. A shortened group works too: “pay/api” finds `org/payments/api` when nothing else fits. If the name alone does not settle it, the model searches your repositories and starts in the one it finds. The service verifies write access and pins the revision before work starts, and does not ask you to confirm. Questions and documents leave the repository unset, and the chat does not ask you for one. If you name no repository, several fit or the one found cannot be attached, wait for the reply, then select **Work in** beside a suggested repository or use **Choose repository** to find one and confirm it. **Work in … and continue** also tells the agent to go ahead with the request already in the chat. **Work in** alone lets you write the next message. The working repository stays fixed for that chat. Start a new chat to switch.

Expand **Worked for** above a reply to see its sources. Select a file to open the highlighted passages, or expand the tool count to see individual calls.

To share instructions and repositories between chats, use a [project](projects.md). Open **No project** before sending your first message, then pick a project or select **New project**. A project can also offer [several repositories to edit](projects.md#work-across-repositories).

**Projects** in the sidebar opens the page that lists, edits and deletes them. Group the sidebar **By project** to see each one with its chats, and point at one to start a chat in it. **Other chats** holds the rest, including chats of a project you deleted. Search and **Load older chats** also reach earlier conversations. Grouping never changes a chat’s permissions or launch settings.

## Use Jira in chat

Open **Account → Settings → Plugins → Jira → Connect**. If the card says **Demo · CODI**, choose **Connect demo**. This uses the shared board at `/jira` without an Atlassian account. Try `@Jira Summarize CODI-101 and add a comment asking for a review.` Confirm the proposed comment and open the issue link to check it. Everyone with access to the board can see the change. The demo supports [common filters](agent-integrations.md#jira-demo) and has no sprints.

For Jira Cloud, review what Boxes can read and change, continue to Atlassian, and authorize the site you use. Check the connected site in Settings. If you see **Setup required**, the API needs [Jira Cloud configuration](agent-integrations.md#jira-cloud-plugin).

Type `@` and select **Jira** or type `@Jira` directly in a new or existing chat. Include it in each request that needs Jira. A repository is optional.

- `@Jira What issues are assigned to me in the current sprint?`
- `@Jira Summarize WEB-42 and its recent comments. What still needs a decision?`
- `@Jira Create a bug in WEB for the search filters resetting on refresh.`
- `@Jira Add a comment to WEB-42 asking for a review, then move it to In Review.`

Jira receives the searches and issue requests. The chat model sees relevant results. Only ask for information you can share with it. You can search by JQL, inspect issues and comments, look up people, projects and issue types, create issues, edit summaries and descriptions, change assignments, comment and use available workflow transitions. Some projects require additional fields that you must complete in Jira.

The agent ends its answer with the changes it proposes. Review the issue and the values, then choose the button below, such as **Create now**. It only sends a message for you, such as “Create the issue in WEB.”, and typing that yourself does the same. The agent then makes the change and answers with the link. **Not now** hides the button, and you can still ask for the change later. Ask for something else to get a new proposal, which replaces the ones before it. If the agent cannot tell whether a change arrived, check Jira first to avoid a duplicate. A new mention while a reply is running queues a separate request. Plan turns only read. Side chats, setup, Reviews and publication preparation do not use the plugin.

Choose **Disconnect** in Plugins to forget this account's grant. Existing chat history and changes already sent to Jira stay in place.

## Ask Codebase Analyst

If your deployment offers [Codebase Analyst](cloud-run.md#codebase-analyst), sign in with GitLab. If your deployment shares the main site’s sign-in, sign in there first and open Boxes. Analyst connects in the background. If the connection expires, reopen Boxes to try again. If automatic sign-in fails or your deployment uses a dedicated sign-in, choose **Account → Connect Codebase Analyst** and sign in with the same verified email. Signing out of Boxes clears the connection for that session.

With **No project**, try “Ask Codebase Analyst which services consume delivery fee events.” In a project with repositories, try “Which other repositories would a change to this API affect?” Chat can consult the index once per turn and check the findings against files it can read. **Worked for** shows when it used Analyst. Indexed results can lag behind a branch or omit dependencies. Only inspected files can appear as verified file citations.

The search can reach beyond your selected repositories, subject to the Analyst service's permissions. It leaves your working repository and edit permissions unchanged. The service receives a short question that can include project names. Keep secrets out of requests. The tool is unavailable in side chats, project setup and Reviews.

## Sending a message

Use the same text box for questions, planning and requests for changes. After selecting a working repository, ask directly to implement a change or run checks. These actions depend on your permissions and the tools enabled by the deployment. Review the draft in **Changes** before confirming publication.

When a reply finishes, the empty message box may suggest a short follow-up. Press **Tab** to insert it, then edit it or press Enter to send. Clearing the box brings the suggestion back. Press Escape while the box is empty to dismiss it.

For work with several steps, the agent lists them when it starts and checks each one off as it goes. The list stays at the end of the chat, with what the agent is doing right now and how long the turn has taken under it. The agent writes the list itself, so it changes as the agent learns more. Questions and small changes have none. Once the answer is there, the list folds away with the rest of the work, and a turn that failed or was stopped shows how far it came.

Messages sent while work is running steer the current turn. The agent reads them after the step it is on and updates its list when they change the work. Stop work, review any partial edits and send new guidance to resume. The chat remembers a request that failed or was stopped, so “try again” is enough. A previously saved plan can still offer **Implement this plan** when it matches the current draft.

## Reference a file

Type `@` at the start of a word to see suggestions grouped by type. File search starts when you type part of a name or path after `@`. Use ↑ and ↓ to choose a match and Enter or Tab to insert it, or click the file. Press Escape to leave what you typed unchanged.

The selected file appears as a chip. Hover over its name to see the full path, or keep typing to add more text and files. Press Backspace once just after a chip to remove it. Undo with Cmd+Z or Ctrl+Z.

Search uses the chat’s selected repositories or the current project. Without a selection it uses the accessible catalog. For catalogs with more than eight repositories, choose a repository first. Selecting a file leaves the working repository unchanged. The agent receives the path, such as `@"src/checkout.ts"` for the working repository or `@"DEV/payments/src/fees.ts"` for another source, and can inspect it with its usual access.

## Dictate a message

The message box has a microphone when the service has a [transcription model](cloud-run.md#dictation). Select it, allow the microphone in the browser and talk. Words appear in italics while they can still change. Select stop or press Escape to turn them into ordinary text at the caret. Send, or press Enter, while you talk: the message goes out once your last words are in it, about a second later. Escape during that second keeps it in the box.

With a cleanup model, filler words go, spoken corrections are applied and coding terms get their usual spelling. Say a file name to [mention the file](#reference-a-file), such as “migration dot sequel” for `migration.sql`. This works for files in the chat’s selected repositories when exactly one matches. Say more of the path to tell files with the same name apart.

The browser streams the recording to the service, which passes it to the transcription provider. The service stores no audio. Text that was dictated but not sent is a draft in the browser like any other. A dictation ends after nine minutes, or 15 seconds without sound from the browser. If the last words are lost, the message stays in the box instead of being sent.

## Slash commands

Type `/` at the start of a message to see the commands for that chat. Keep typing to filter them, then use ↑ and ↓ to highlight a command and Enter to run it. You can also click a command. Press Escape to keep the text in the message box.

Use `/changes` to view edits, `/copy-link` to copy a link that only you can open, `/share` to [share the chat](#share-a-chat), or `/model` to open model settings when available. Use `/stop` while work is running. Once it stops, `/archive` removes the chat from Recents. Choose **Undo** to restore the chat and return to it. Use `/new` to start a chat.

## Share a chat

Select the share icon at the top of a chat, choose **Public**, then copy the link. Send it to anyone who can sign in to this deployment. A shared chat never appears in their lists or search.

- **Read-only.** Others can read it. They cannot reply, and they get no access to the chat itself.
- **A copy.** It covers the chat through its last finished turn. Later messages stay private until you select **Update shared copy**, which keeps the link.
- **Messages and answers only.** Attached files, documents, changes, commands, tool activity, memory, Jira requests, side chats, sub-agents’ reports and merge request reviews are left out. A turn that failed or was stopped shows only that it ended.
- **Off for good.** Choosing **Private**, or deleting the chat, stops the link at once. Sharing again creates a new link. Archiving a chat leaves its link on.

An answer can quote code or data from a repository that the reader cannot open. The service does not check a reader’s repository access, so read the chat over first.

You can share a chat after its first answer. Environment setup chats, reviews and sub-agents’ own chats cannot be shared.

## Side chats

Choose **Start side chat** from the chat options menu, or open the panel and select **Side chat** beside **Changes**. Ask a question while the main task keeps working. Each answer uses the task’s recent messages and progress, plus the earlier exchanges in that side chat. The model has no tools and cannot inspect files, edit code or run commands.

A new side chat starts with the main chat’s model and thinking level. Select the model below the side chat input to change either setting for that chat alone. Reopening a side chat restores the settings used for its last reply.

If you ask for work, read the proposed message and select **Keep here** or **Send to main chat**. Only the approved message goes into the main chat, where the usual permissions and visibility apply. Select **From side chat** on that message to reopen the discussion. The history menu in the panel lists your other side chats for the task.

## Sub-agents

A chat can hand independent pieces of a request to sub-agents. Each one is a chat of its own with a fresh context, its own model and one task. They work at the same time and report back. The main chat then gives you one combined answer.

Ask for them in your message, for example “Use sub-agents to compare the three clients.” The agent also starts them itself when a request splits into independent pieces that are each real work, such as research across different areas. It keeps small or tightly coupled work in the main chat. Every sub-agent is a whole conversation and knows only the brief it was given, so more of them cost more.

To choose the model, name it in the message: “Use two sub-agents on the smaller model for the lookups.” Any model in the chat's model list works, by its ID or by words that pick out exactly one. Without a name, a sub-agent uses the main chat's model and thinking level.

Each sub-agent has a mark of its own shape, which it keeps wherever it is named. The mark fades out and back while the sub-agent works. The main chat says in one line where it started sub-agents, and keeps that line current: “Session map finished, Token audit and Login tests started working.” What a sub-agent answered is not repeated there. The chat's details count them in one line, such as “2 working, 1 done”.

Select either line to open **Sub-agents** in the panel beside the chat. It lists them by how far along they are, each with the start of its report. Select one to read its brief, its work and its answer, and to stop it while it works. The sidebar lists only the main chat, whose dot also shows when one of its sub-agents is working or needs an answer.

A sub-agent's chat is read-only. It takes messages only from the main chat, so tell the main chat what a sub-agent should know or do next. You can write to the main chat while its sub-agents work.

Messages pass both ways:

- **Reports.** When a sub-agent's turn ends, its answer goes to the main chat as that sub-agent's report. The main chat continues once every sub-agent has reported.
- **More work.** The main agent can send a sub-agent a correction or a further task. The sub-agent keeps its context.
- **Questions.** A sub-agent that cannot continue without a decision asks the main chat, which starts a turn to answer it.
- **Notes.** A sub-agent can pass something on before its report, as a message that needs no answer. The main chat reads it in its next turn.

A sub-agent works on the same repositories and the same commit as the main chat. It starts from the main chat's draft as it is at that moment, unsaved edits included, and from there keeps a private draft of its own. What the main chat changes afterwards does not reach it. When the reports are in, the main chat brings every sub-agent's changes into its own draft without being asked, so there is one set of changes to review and one branch to publish. Changes to different lines are merged automatically. Where several sub-agents changed the same lines, the main agent writes the combined version. Say so in your message if you want the changes kept apart. Each sub-agent's own draft also stays in its chat. Once the sub-agent has changed something, its Changes also list the edits it started from, and undoing or discarding its work goes back to those. Sub-agents cannot see each other's changes and cannot start sub-agents.

Only your own messages give permission. A sub-agent can change files only when your message in the main chat asked for changes. Briefs, reports and questions between agents are labelled as such for the model and can never start an edit, a publication or a Jira request by themselves. A pull or merge request you asked for in the main chat still opens when the reports are in. Combining the changes of sub-agents that your message allowed to change files is part of that same request.

A chat can have six sub-agents working at once (`AF_CHAT_SUBAGENTS`) and can start 24 in all. They do not count toward your own limit of active chats. Stopping the main chat leaves its sub-agents running: stop each one from the Sub-agents panel or in its own chat. Archiving or deleting the main chat does the same to its sub-agents once none of them is working.

## Memory

Chats remember what you tell them about yourself and how you work, across all repositories and projects. Say “remember that I use pnpm” or mention it in passing: the agent saves lasting facts and preferences on its own. **Memory updated** appears in the chat whenever it does. Open it to see what was saved.

Every request carries your whole list, up to 100 memories of 300 characters each, so nothing has to be searched for. The list goes along with your message and is not kept in the chat's history. A memory you delete is gone from the next message on, but answers already given stay as they are. Memories are background for the agent. They never give it permission to edit, run or publish anything.

**Settings > Memory** lists what is saved. Edit or delete a memory there, add one yourself, or tell the agent in plain words what to remember, change or forget. **Use memory in chats** turns memory off for all chats and keeps the list. Only you can read your memories.

A change is saved only when your own messages in the chat support it, which a separate model request checks. This keeps text in a repository or web page from planting a memory. Credentials are refused. Sub-agents and plan turns read memories but do not change them, and side chats do not use them.

## Skills

A skill is a set of instructions you write once, for work you ask for often. You call it up by name, or the agent uses it when your request fits. Create one in **Settings > Skills**: a name such as `fix-tests`, a description of what it does and when to use it, and the instructions. You can have 30 skills with up to 16,000 characters of instructions each. Only you can see and use yours.

Type `/` in the message box and pick the skill. Any part of its name finds it, so `/request` finds `create-pull-request`. It goes to the start of the message, and you add the details after it: `/fix-tests in billing`. The name counts only at the start of a message. Skills are listed under the built-in commands, whose names a skill cannot take.

In the chat, a message you sent with a skill shows it as a chip. Click it to read the skill in the side panel, as it is saved now, and choose **Edit** there to change it. If you rename or delete the skill, older messages show the name as plain text. Files and `@Jira` in your messages are chips too, but do not open.

The agent also uses a skill by itself when you ask for the work its description covers. It sees the names and descriptions of your skills with each message, and reads the instructions only of the one it picks, up to three in a turn. **Used skill** above its work names the skill, and a click opens it. The description decides when that happens, so say in it when to use the skill. To keep a skill for when you type its name, turn off **Let the agent use it by itself** in its form. **Settings > Skills** shows how often each one was used, and when last.

To have the agent write one, start a message with `/create-skill` and describe the work, or choose **Write with the agent** in **Settings > Skills**. In a chat that already did the work, ask it to turn that into a skill. The agent may ask a question or two, then ends its answer with the draft in full. **Save now** sends “Save the skill.” for you, and the agent saves it. It saves nothing before you ask. Ask for changes to get a new draft, which replaces the one before it, or edit the skill in **Settings > Skills** once it is saved. It can also draft a new version of a skill you have: name the skill and say what should change. If you change that skill yourself before saving the draft, ask for a new one.

The instructions go to the model with your message. They stay active for the messages that follow until you name another skill, and the agent leaves them aside for unrelated work. The chat keeps the name you typed, not the instructions, so an edit applies from the next message in every chat and a [shared chat](#share-a-chat) never shows them. If you name a skill while the agent is working, it starts with the next turn. Sub-agents choose from the same skills, and can also use the one your chat works by. Side chats, project setup and turns that only prepare a publication do not use skills.

What a skill says to do counts as your own request, since you wrote or approved it. A skill such as `create-pr` that says to open a pull or merge request opens it, without asking again and without the button. One that fixes tests changes files, while one that only reviews code does not. The checks for edits and publication read your message with the skill. Your message wins where they disagree: `/create-pr, but let me look first` waits for you. A skill the agent picked by itself counts only if your message asks for the work the skill describes, because text in a repository or a web page could have led the agent to it.

Naming a skill that mentions `@Jira` turns Jira on for that message. One the agent picks by itself does not, and the agent says so. Changes in Jira still wait until you say so. Credentials are refused when you save.

## Documents

Ask for a document, report, page, table or diagram and the agent writes it as a file of its own that opens beside the chat. It also starts one itself when a result is worth keeping. Documents belong to the chat, only you can read them, and they never enter a repository or a draft.

A Markdown document opens as soon as it has a title. Each part the agent still has to write shimmers with a few words on what will go there, and the agent replaces it as its research turns something up. If the turn stops first, those parts say **Not written**. Ask the agent to go on to have them filled in. Other formats arrive complete.

| Name ends in        | Shown as                     | Download                                 |
| ------------------- | ---------------------------- | ---------------------------------------- |
| `.md`               | A page to read               | Word, PDF or Markdown                    |
| `.html`             | A working page               | The file                                 |
| `.svg`              | A drawing                    | The file                                 |
| `.csv`              | A table, up to 1,000 rows    | The file, which opens in any spreadsheet |
| Another text format | Its text, with code in color | The file                                 |

Ask for a change in the chat and the agent saves the next version. Choose an earlier one from **Version** above the document. Sections being filled in for the first time do not add versions. Reopen a document from its card in the chat, from the chat's details or from a new tab in the panel. A document opens by itself only while it is being written and only where the window has room for both.

Copying a Markdown document keeps its formatting. In the source view it copies the Markdown.

An `.html` document runs in an isolated frame. It has no network access, storage or forms, cannot read the app or your session, and its links to other sites do not open. Word and PDF files are made in your browser from the Markdown. **PDF** opens the print dialog, where you save the file. Pictures in them become links.

A document holds up to 200,000 characters. A chat holds up to 50 documents with 200 versions each. Deleting the chat deletes them. Sub-agents report in text and cannot write documents.

## Changing models

Select the model beside **Send** to choose another model for this chat. A preview appears above the composer. Choose the original model again to undo the switch before sending. Once you send, a line above the message records the switch. Hover over the information icon, focus it or tap it to learn how switching can affect earlier context.

Use **Default** to slide through recommended combinations of model and thinking effort. Choose a specific model to adjust only its **Thinking** level. Select **Default** again to return to the recommended set. If a reply is in progress when you change either setting, Enter queues your message for the next turn. The current reply continues with its original settings. Queued messages share one turn and use the last settings selected in the queue. Removing a queued message or sending it as steering also removes its settings from the queue.

## Attaching context

Choose the paperclip, drop files anywhere in the main chat or paste an image into the message box. Select a card to preview the file. Choose **×** to cancel or remove a file. Add a message and send when the chat is idle. If a reply is running, you can prepare files for the next turn.

Pasting 2,000 or more characters attaches it as `Pasted text.txt` instead of filling the message box. Shorter text stays in the message. To edit an attached paste, choose **Edit in message** on its card, which moves the text to the end of your message if it fits. To paste long text into the message directly, press Cmd+Shift+V (Ctrl+Shift+V on Windows and Linux). Pasted text also stays in the message while a reply is running or several edit targets are selected, unless it exceeds the 20,000 character message limit. Invisible characters are removed from attached pastes.

Attach up to six files of up to 10 MB each. As soon as you attach a file, the browser prepares it locally and uploads the prepared content to the server while you type. Chat does not scan files for credentials or redact values. The model only receives the files after you send the message.

You can select **Send** while a file is uploading. The message waits for all transfers to finish. If a transfer fails, choose **Retry upload** or remove the file and send again. Canceling an upload also cancels a waiting send.

- UTF-8 text, code, Markdown, JSON and CSV keep their text. For PDFs (up to 100 pages) and Word documents (.docx), the model receives only the extracted text. The combined text limit is 48,000 characters. For scanned pages, attach images.
- PDF cards show the first page when available. Open the card and choose **Extracted text** to review what the model receives from all pages. If the first page is unavailable, the card shows the text.
- HEIC, HEIF, PNG, JPEG, WebP and GIF share a resized still image with a compatible model. You can attach up to six images. The browser resizes each image independently.

Removing a file requests deletion of its private upload. Leaving the page or reloading clears the attachment cards. Unclaimed uploads expire after an hour, even if the browser disconnects. You can retry an expired upload while the card is still open.

After sending, select a card above your message to reopen the preview. These private previews stay with the chat until you delete it. The model receives the files for that turn only. A reply can still discuss their contents. Attach files again if you need the model to inspect them on a later turn.

Files cannot choose a working repository. Select the repository yourself before asking for changes. Attachments are unavailable for a launch with multiple edit targets, setup, side chats and plan approval.

## Read, edit and run commands

- Repository reads use the code host or a local Git repository. A new chat opens before anything is read, and its first turn finds the commits to work from. The working revision stays pinned to a commit across turns. A plain Git catalog entry must resolve to an absolute local path or a `file://` URL. Use the GitHub connector locally or the GitLab connector for hosted repositories.
- Edits are replayed against the pinned revision and saved privately in PostgreSQL. Review the diff under **Changes**. A read-only repository permits inspection and, when enabled, commands. It does not receive draft edits or publication. A chat with several repositories [keeps a draft for each](projects.md#work-across-repositories).
- The first command creates a checkout, runs setup once and applies the saved draft. Setup errors appear in command output so the agent can diagnose them. Subsequent commands in the same workspace reuse installed dependencies and build output. Network access follows the configured container network. Setup and packages can execute code.
- After a command, eligible text changes become part of the draft. The limits are 80 files, 256 KiB per file and 2 MiB for the serialized changes. Ignored files, binaries, generated directories and unsupported paths may stay only in the checkout. Review any unsaved paths and incomplete capture warnings. When a file can no longer be saved, its earlier saved version remains in the draft.
- Closing or losing a workspace discards its temporary files. The next command restores the pinned commit and saved draft in a fresh checkout. A restart or another service replica can also cause a fresh checkout. A lost command with an unknown outcome is reported to the chat. Check for side effects before retrying.

## Choose the deployment settings

| Setting                          | Default                         | Effect                                                                                                                                                                                                 |
| -------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AF_SANDBOX_PROVIDER`            | `docker`                        | Uses Docker or Podman via `AF_SANDBOX_RUNTIME`. The single-container deployment uses `process`. `cloud-run` uses [Cloud Run sandboxes](cloud-run.md#isolated-shell-commands-with-cloud-run-sandboxes). |
| `AF_SANDBOX_CLOUD_RUN_TEMPLATE`  | None                            | Runs every `cloud-run` sandbox in this one template. Unset, the chat's toolchain selects `node`, `python`, `dotnet`, `rust`, `go` or `universal`.                                                      |
| `AF_SANDBOX_CLOUD_RUN_EGRESS`    | `false`                         | Gives `cloud-run` sandboxes outbound network. All or nothing: every address the service can reach. Off, installs fail quickly.                                                                         |
| `AF_CHAT_SHELL`                  | Off for `process`, otherwise on | Controls commands. Reading, editing and publication work without a shell.                                                                                                                              |
| `AF_CHAT_WEB`                    | `true`                          | Offers public page retrieval for ordinary chat turns. Behind a proxy it also needs `AF_CHAT_WEB_PROXY`.                                                                                                |
| `AF_CHAT_WEB_PROXY`              | `false`                         | Sends those pages through the service's own proxy, which then decides what is reachable.                                                                                                               |
| `AF_CHAT_AUTO_PUBLISH`           | `true`                          | Lets the agent push while it works when the requester's message asks for a request or a push. `false` always waits for the button.                                                                     |
| `AF_CHAT_SUBAGENTS`              | 6                               | Caps the [sub-agents](#sub-agents) one chat has working at once. `0` turns them off. Each one is a model turn of its own, counted by `AF_CONVERSATION_MAX`.                                            |
| `AF_SUGGESTIONS_MINUTES`         | 2                               | Minutes between looks at the open requests of the projects people use, for [suggestions](projects.md#suggestions-from-your-open-requests). `0` turns them off.                                         |
| `AF_SUGGESTION_MODEL`            | `AF_AUTHOR_MODEL`               | The model that judges what is new on those requests.                                                                                                                                                   |
| `AF_CHAT_WORKSPACES`             | 8                               | Caps retained checkouts per service and concurrent queued chat operations.                                                                                                                             |
| `AF_CHAT_WORKSPACE_IDLE_MINUTES` | 30                              | Removes idle checkouts. The least recently used idle checkout can be removed sooner when capacity is full.                                                                                             |
| `AF_TRANSCRIPTION_MODEL`         | None                            | Turns on [dictation](#dictate-a-message) with a live transcription model. See [the setup](cloud-run.md#dictation).                                                                                     |
| `AF_CONVERSATION_MAX`            | 8                               | Caps simultaneous model turns across replicas.                                                                                                                                                         |
| `AF_USER_MAX_ACTIVE_TASKS`       | 5                               | Limits active work per user.                                                                                                                                                                           |
| `AF_VERIFY_TIMEOUT_SECONDS`      | 300                             | Bounds each setup step.                                                                                                                                                                                |
| `AF_WORKER_MAX_ATTEMPTS`         | 3                               | Limits recovery attempts for interrupted turns.                                                                                                                                                        |
| `AF_GITLAB_REVIEWS`              | `false`                         | Enables personal GitLab Reviews, discussions, CI status and on-demand traces. Discussion writes require write mode. Fixes require GitLab publication access.                                           |

**Process commands are for trusted development only.** They run with the service's filesystem, network and identity. Code from any readable repository, including setup scripts and dependencies, can reach service credentials and data. Enabling them requires both `AF_CHAT_SHELL=true` and `AF_DEPLOYMENT_ENV=dev`. Keep this mode off on shared or production services. For container workspaces, restrict egress and avoid credentials, sensitive files and shared writable volumes.

**Cloud Run sandboxes run commands in a container apart from the service.** A sandbox starts from its template's image and receives none of the service's environment or cloud identity. It has no network unless `AF_SANDBOX_CLOUD_RUN_EGRESS=true`. Commands need no `AF_DEPLOYMENT_ENV`. A chat runs in the template for its [toolchain](environments.md#how-the-environment-is-chosen). Sandboxes are a Google preview feature. Read [the setup and its limits](cloud-run.md#isolated-shell-commands-with-cloud-run-sandboxes) before enabling them.

The web tool reads HTTP or HTTPS text content, checks each redirect and connects to vetted public addresses. It accepts up to eight calls per turn, waits up to 15 seconds per call and retains at most 1 MiB of response data and 12,000 characters of text. Use `AF_CHAT_WEB=false` where chats must not read public pages. This setting controls the page tool only. Shell network access has its own policy.

**Web pages behind a proxy are off by default.** The proxy resolves each host itself, so the service cannot guarantee which address it reaches. Set `AF_CHAT_WEB_PROXY=true` to accept that and send pages through the service's proxy. Do this only when the proxy itself refuses internal destinations. The service still checks every address and redirect first. It refuses:

- Internal host names and every IP address.
- Hosts in `NO_PROXY` and their subdomains.
- Hosts that the service resolves to a private address.

A host the service cannot resolve goes to the proxy, which decides. Pages never bypass the proxy. The tool opens addresses the model already knows. It does not search the web.

## Publish deliberately

A chat can suggest publication. The requester starts it, in one of two ways.

- **Ask in the message.** “Add the test, then open a merge request” is enough. You can also ask while the chat or its sub-agents are still working. When the work is done, a separate check reads only what you typed since the chat last published or was stopped, with the [skills](#skills) in use, and decides whether a request to publish still stands. If it does, the agent pushes as one step of its work and then tells you what came of it, even when a sub-agent's report started that turn. No button is shown. A later message can withdraw or postpone the request. Repository text, tool output, other agents and the model's own words cannot start it. A message that arrives before the push starts is read first. Afterwards the agent can only offer the button in that turn. Set `AF_CHAT_AUTO_PUBLISH=false` to always use the button.
- **Use the button.** Check the changed files, then choose **Create PR**, **Create MR**, **Push branch** or **Commit and push** under them. The button sends the agent a message for you. It writes the commit message and any title and description, and pushes without another question. Follow-up commits reuse the published branch. A chat started from a [suggestion](projects.md#suggestions-from-your-open-requests) adds its commit to the request it is about.

To write the public text yourself, open the menu beside the button in the chat’s details and choose **Edit details first**. A plain Git push or a follow-up commit prepared this way shows a preview to confirm.

Opening a chat shows its changes as last saved, without asking the code host. The host is asked when you push or open a diff. If the branch has moved or is gone by then, the push is refused before the agent starts and the chat says why. When a write outcome is uncertain, choose **Check again** before taking another action.

The preview records checks already run on that exact draft. It does not run a second verification or independent review. Configure required checks on the code host. CI can run after the branch is pushed.

- Plain Git and the local GitHub CLI use `AF_SCM_GIT_MODE`. GitHub also requires single-user local auth and `AF_GITHUB_ENABLED=true`.
- GitLab uses `AF_SCM_GITLAB_MODE`. Publication requires the enabled GitLab connector without a Git URL template override. Personal sign-in uses the requester's own token.
- Both modes default to `read-write`. Choose `read-only` for each provider where publication is not approved. A repository's own read-only setting still applies.

## Upgrade

1. Pause intake, let legacy jobs finish and reconcile any uncertain writes. Retain the database, including old task history. Legacy background tasks can be viewed after the upgrade. Start a new chat for follow-up work.
2. Review the provider write modes and shell defaults before switching. Remove retired conversation, runner, dependency and GitLab feature settings from all overlays. The service lists incompatible settings at startup. See the [cloud example](../.env.example), [local example](../.env.local.example) and [migration guide](runners.md).
3. Apply database migrations, then roll out matching API and web builds. Start only the API service. Give it CPU time outside requests. Stop scheduling separate agents for CLI, MCP or Jira submissions and remove any requests for automatic review rounds or existing pull request targets.
4. Verify repository access, a private draft, a second command and a restored draft with a trusted fixture. Check the publication preview without approving a write. For rollback, drain work again and restore matching images and settings together.

## Compatibility

Deploy the web app and API together and apply [all migrations](../packages/db/migrations). The catalog advertises `chatWorkspace` for chat, `projects` for projects, `workspaceEnvironments` for private repositories, plus `chatModes` and `imageModels`. Each conversation request can carry a `turn` with `intent`, an optional `attachment` or an approved plan ID, and a separate request ID for safe retry. A mode change, attachment or approval requires an idle chat. Older API clients can omit the turn. Once a chat uses explicit modes, omitting one on a new turn defaults to Ask.

New chat requires all three. If the API is incompatible, the composer keeps the unsent prompt and blocks submission.

[Project and repository test](../apps/api/test/chat-workspace.test.ts) · [PostgreSQL test](../apps/api/test/chat-turn.test.ts) · [Repository and plan tests](../packages/core/test/repository.test.ts) · [Chat controls](../apps/web/test/chat-turn.test.tsx) · [Navigation](../apps/web/test/workspace.test.tsx) · [Scroll restoration](../apps/web/test/follow-latest.test.tsx)
