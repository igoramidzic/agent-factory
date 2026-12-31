# Chats

Ask about code, have it changed, run its checks and publish the result, all in one conversation. Chats run on the service, so they go on when you close the browser. The web app, [other agents](agent-integrations.md) and the [Jira demo board](agent-integrations.md#jira-demo) all start the same kind of chat. Only you see yours.

Using a chat: [repositories](#projects-and-repositories) · [messages](#send-steer-and-queue) · [files](#attach-files) · [changes and commands](#changes-and-commands) · [publishing](#publish-deliberately) · [documents](#documents) · [skills](#skills) · [memory](#memory) · [sub-agents](#sub-agents) · [side chats](#side-chats) · [sharing](#share-a-chat) · [feedback](#give-feedback) · [deleting](#delete-a-chat) · [Jira](#use-jira-in-chat) · [many repositories](#ask-about-many-repositories) · [Codebase Analyst](#ask-codebase-analyst). For operators: [settings](#choose-the-deployment-settings).

Open **New chat**, type and press Enter. Shift+Enter starts a new line. Text you have not sent is kept in this browser, separately for every chat. Find earlier chats in the sidebar, or search all of them with ⌘K or Ctrl+K.

## Projects and repositories

**In a [project](projects.md)**, a chat has the project's instructions and repositories. It has them side by side and can [read, edit and run commands in all of them](projects.md#work-across-repositories).

**With No project**, it starts without a repository. Ask something general, or a question such as “Which repository calculates delivery fees?” The agent searches your catalog and connected accounts and reads committed files in up to five repositories per turn, or ten with a [codebase index](#ask-about-many-repositories). Search results can be incomplete. Nothing of this gives the chat a repository to change.

Ask for a change to get one: “Add a unit test to billing-api.” The agent starts work in the repository you name, without asking you to confirm. A shortened group works too: “pay/api” finds `org/payments/api` when nothing else fits. If several fit, or you name none, the answer has a button for each likely one and **Choose repository** for any other. **Work in … and continue** also tells the agent to go ahead with what you asked. Such a chat keeps the repository it got. Start a new chat for another one, or use a project.

The service checks your access and pins the current commit. The chat keeps reading and changing that commit, whatever is pushed meanwhile.

### Choose a branch

The branch button under the message box shows the branch that work starts from. Open it to search the repository's branches and pick another. With several repositories it shows the branch of one of them and how many others there are. Open it to see them all and choose a branch for each.

In a chat under way, the same button shows the current branch. You can switch once the agent has finished its reply, and the chat notes the change. The chat then takes the newest commit of that branch. As soon as the chat has edits in a repository or has published from it, that repository stays on its branch. Start a new chat to work from another one.

A chat's first pull or merge request goes to the branch it started from, so work that began on `release/2.4` is proposed for `release/2.4`.

Open **Worked for** above an answer to see each step, such as what a search looked for, and open a step for more. **Sources** at the end lists the files the answer rests on. A file opens at the lines the agent read.

## Send, steer and queue

Questions, plans and requests for changes all go in the same box. While the agent works:

- **Enter** steers. The agent reads the message at its next step.
- **⌘Enter or Ctrl+Enter** keeps it for the next turn. Queued messages share one turn. You can edit, remove or send them now.
- **Stop** ends the turn. The chat remembers what you asked, so “try again” is enough, also after a failure.

For work with several steps, the agent lists them below its work so far and checks them off as it goes, with how long the turn has taken under the list. It changes the list when it learns more or you steer it. Once the answer is there, the list folds away with the rest of the work. A turn that failed or was stopped shows how far it came.

After an answer, the empty box may suggest a next message. **Tab** inserts it, and Escape dismisses it.

### Choose a model

Select the model under the box. **Default** is a slider through the recommended pairs of model and thinking. With a model of your choice you set only the thinking. A change applies from your next message on, also while the agent works: it goes on with the new model or thinking from the step at which it reads the message. A line in the chat records a new model, and a quieter one a new thinking level. A reply about images can't switch to a model that takes none, so queue the message then. The information icon there says how a switch affects what the model still knows.

### Mention files

Type `@` and part of a name or path to find a file, and insert it with Enter or Tab. It appears as a chip. The agent gets the path and decides what to read. The search covers the repositories of the chat or project, or your whole catalog when there is none. With more than eight repositories, choose one first.

### Attach files

Use the paperclip, drop files anywhere in the chat or paste an image. A message takes six files of up to 10 MB each. You can send while a file is still uploading: the message waits for it. A file that fails has **Retry upload**.

- **Text**: code, Markdown, JSON, CSV and other UTF-8 text, PDFs of up to 100 pages and Word documents (`.docx`). The model gets only the extracted text, 48,000 characters in all. Open a PDF's card and choose **Extracted text** to see what that is. Attach a scan as images.
- **Images**: PNG, JPEG, WebP, GIF, HEIC and HEIF, for models that can see them. The browser makes them smaller.
- **Long pastes**: 2,000 or more characters become a file, `Pasted text.txt`. **Edit in message** moves it into the box if it fits. ⌘⇧V or Ctrl+Shift+V pastes into the box right away, which holds 20,000 characters.

The model sees the files in that turn only. Attach them again if it has to look once more. The previews stay with the chat until you delete it. The service does not check files for credentials. A file never chooses the repository. Setup chats and side chats take no files. Uploads that are not sent expire after an hour.

### Dictate a message

The box has a microphone when the service has a [transcription model](cloud-run.md#dictation). Words in italics can still change. Stop, or press Escape, to turn them into text, or press Enter to send as soon as the last words are in, about a second later. Escape during that second keeps the message in the box.

Filler words go and spoken corrections are applied. Say a file name to [mention the file](#mention-files), such as “migration dot sequel” for `migration.sql`, if exactly one file matches. Say more of the path to tell two apart.

The browser streams the recording to the service, which passes it to the transcription provider and stores no audio. A dictation ends after nine minutes. A pause in speaking does not end it, but 15 seconds without anything from the browser do. If the last words are lost, the message stays in the box.

### Commands

Type `/` at the start of a message to pick a command or a [skill](#skills): `/new`, `/changes`, `/model`, [`/plan`](#plan-first), `/side-chat`, `/share`, `/copy-link` for a link that only you can open, `/stop` while work runs and `/archive` once it does not. Archiving takes the chat out of the sidebar, and **Undo** brings it back.

## Plan first

In plan mode the agent looks around and proposes a plan before it changes anything. Type `/plan` and what you want, in a new chat or an open one. The command stays at the start of your message. `/plan` alone only turns the mode on, and **Plan** under the box turns it off.

- **Nothing changes.** The agent reads and searches as usual, also in Jira and with sub-agents that only read. It has no tools to edit files, run commands, write documents, propose changes in Jira or remember something, and it cannot push.
- **The plan opens beside the chat**, as a page to read. Close it whenever you like: the line in the conversation, **Open plan** and **Plan** under **New tab** open it again. Where the panel would cover the chat, it waits for you to open it.
- **You decide.** While a plan waits, a card takes the place of the box. **Accept** (⌘Enter or Ctrl+Enter) turns plan mode off, and the agent starts on that plan. **Revise…** (Escape) asks what should change, and the agent proposes the plan again. **Reject** leaves it, and the chat stays in plan mode. Turn the mode off to go on without deciding.
- **Accepting covers the edits, not a push.** The changes land in the [private draft](#changes-and-commands). [Publishing](#publish-deliberately) still takes your word.
- **While the agent works**, a message that turns the mode on or off waits for the next turn.

A question in plan mode gets an answer rather than a plan. A plan is accepted in the web app or the Mac app.

## Changes and commands

- **Edits** are saved in a private draft, on top of the pinned commit. They stay there when the branch moves on. Nothing reaches a branch. **Changes** shows the draft. The answer that last changed files lists them, and the list stays there as the chat goes on. Ask the agent to take back what you do not want. A chat with several repositories keeps [a draft for each](projects.md#work-across-repositories). A repository that you cannot push to takes edits too. Only publishing them needs push access.
- **Commands** run in a [workspace](projects.md#what-stays-alive). The first one checks out the commit, runs [setup](environments.md#setup) and applies the draft. If setup fails, its output comes with the command's, so the agent can see why.
- **Files that a command changes** become part of the draft: up to 80 text files, 256 KiB each and 2 MiB of changes together. Ignored, binary and generated files stay in the workspace only. **Changes** warns when something could not be saved, and the last saved version stays.
- **A lost workspace** is rebuilt from the commit and the draft with the next command. When the chat cannot tell whether a command ran, it says so and does not repeat it. Check for side effects first.
- **Your own checks decide.** What ran in the chat is information. Set required checks on the code host.

## Publish deliberately

A push or a request always starts with you, in one of two ways.

- **Ask for it.** “Add the test, then open a merge request” is enough. You can also ask while the agent works. When the work is done, a separate check reads only what you wrote since the last push or stop, and the [skills](#skills) in use. If your request still stands, the agent pushes as one step of its work and then tells you what came of it, also when a sub-agent's report started that turn. A later message can take the request back: one that arrives before the push starts is read first. Repository text, tool output, other agents and the model's own words cannot start it.
- **Use the button.** Under an answer or in the chat's details: **Create PR**, **Create MR**, **Push branch**, or once there is a branch **Commit and push**, which the details call **Commit**. It sends the agent a message for you. So does **Not now**, which tells it to wait. The X only puts the buttons away.

Either way the agent writes the commit message, title and description, and the service pushes without another question. Requests are opened as ready. Before each answer the agent is told where a push would go: into a request of its own at first, for the branch the chat works on, and to the chat's own branch from then on. It cannot choose another place. To propose work for another branch, start a chat from that branch. The texts may not mention anybody, so a package such as `@acme/money` stands in backticks in the description, and without its `@` in the title and the commit message. Later commits go to the same branch, and a chat from a [suggestion](projects.md#suggestions-from-your-open-requests) adds its commit to the request it is about. Nobody reviews the change and no checks run at that point: the code host does that after the push.

To write the texts yourself, open the menu beside the button in the details and choose **Edit details first**. A plain Git push or a later commit then shows a preview to confirm.

A first push starts a new branch from the pinned commit, so newer commits on the branch the chat began on do not stop it. A further push is refused if someone else pushed to the chat's own branch, and any push is if the branch is gone. The chat says why before the agent starts. Stopping the agent stops its push too, unless that has already reached the code host. When it is not known whether a push arrived, choose **Check again** before you do anything else.

## Documents

Ask for a report, page, table or diagram and the agent writes it as a file that opens beside the chat. It also does so by itself when a result is worth keeping. Documents belong to the chat. They never enter a repository.

| Name ends in        | Shown as                     | Download                                 |
| ------------------- | ---------------------------- | ---------------------------------------- |
| `.md`               | A page to read               | Word, PDF or Markdown                    |
| `.html`             | A working page               | The file                                 |
| `.diagram`          | An animated diagram          | The file, which holds JSON               |
| `.svg`              | A drawing                    | The file                                 |
| `.csv`              | A table, up to 1,000 rows    | The file, which opens in any spreadsheet |
| Another text format | Its text, with code in color | The file                                 |

- A Markdown document opens as soon as it has a title. Parts that are still to come shimmer and are filled in one by one. If the turn stops first they say **Not written**: ask the agent to go on.
- Ask for a change to get the next version. **Version** above the document has the earlier ones.
- Ask “Show me the infrastructure of this project” or “How does a request get to the database?” for a diagram of parts and the links between them. **Play** goes through a request step by step, as do the arrow keys. Select a part for its note, links and files. The agent reads the code first and is told about files it names but has not seen. Check what matters to you: a file that exists does not prove that an arrow is right.
- **Artifacts** in the sidebar has the documents of all your chats, the one written last first. Search by title, file name or chat, or pick a type. Each opens on a page of its own with its versions and downloads, also when its chat is in the archive. To change one, open its chat and ask.
- Select a file of a part to open the lines the agent read there, at the commit it read. Files it did not read are only named, as are all files in diagrams from before this was possible and in those opened from **Artifacts**.
- Fold a group of a diagram into one box for the simple view, and unfold it for the details. A diagram with more than 20 parts starts folded. Folding changes only what you see, not the document.
- An `.html` document runs in an isolated frame, without network access, storage or forms, and cannot read the app or your session.
- Word and PDF files are made in your browser. **PDF** opens the print dialog. Pictures become links.
- A document holds 200,000 characters, a chat 50 documents with 200 versions each. Deleting the chat deletes them.

## Skills

A skill is a set of instructions you write once for work you ask for often. Create it in **Settings > Skills** with a name such as `fix-tests`, a description of what it does and when to use it, and the instructions. You can have 30, with 16,000 characters each. Only you can see and use yours.

- **By name.** Start a message with it and add the details: `/fix-tests in billing`. Typing `/` finds a skill by any part of its name. It stays in use for the messages that follow until you name another one.
- **By itself.** The agent sees the names and descriptions with each message and picks up to three in a turn when you ask for the work they describe. **Used skill** says which one. Turn off **Let the agent use it by itself** to keep a skill for when you name it.
- **Written by the agent.** Send `/create-skill` with a description of the work, or ask for a skill in a chat that already did the work. The answer ends with the draft in full. **Save now** sends “Save the skill.” for you, and nothing is saved before that. Ask for changes to get a new draft. The agent can also draft a new version of a skill you name.

**What a skill says to do counts as your own request,** since you wrote or approved it. A `create-pr` skill that says to open a pull request opens it, without a button. One that only reviews code changes nothing. Your message wins where they disagree: `/create-pr, but let me look first` waits for you. A skill that the agent picked by itself counts only if your message asks for the work it describes, because text in a repository or a page could have led the agent to it.

A skill can work with Jira once you [connected it](#use-jira-in-chat). Changes in Jira still wait for your word.

The chat keeps the name, not the instructions, so an edit applies from the next message in every chat. Click the chip on a message to read or edit the skill. Sub-agents choose from the same skills. Side chats, project setup and turns that only publish use none. A skill with a credential in it is refused.

## Memory

Chats remember what you tell them about yourself and how you work, across all repositories and projects. Say “remember that I use pnpm”, or mention it in passing. **Memory updated** in the chat shows what was saved. **Settings > Memory** lists everything: edit or delete an entry, add one, or say in plain words what to change. **Use memory in chats** turns memory off and keeps the list.

- Your whole list, up to 100 entries of 300 characters, goes along with each message. It is not kept in the chat's history, so what you delete is gone from the next message on.
- Only you can read it. A shared chat leaves it out.
- It is background. It never allows an edit, a command or a push.
- An entry is saved only if your own messages support it, which a separate check decides. So text in a repository or a page cannot plant one. Credentials are refused.
- Sub-agents read it but do not change it. Side chats do not use it.

## Sub-agents

A chat can hand independent pieces of work to sub-agents, which work at the same time and report back. You get one combined answer. Ask for them, as in “Use sub-agents to compare the three clients”, or leave it to the agent, which starts them for pieces that are each real work. Each one is a whole conversation that knows only its brief, so more of them cost more.

They use the chat's model and thinking unless you name another: “Use two sub-agents on the smaller model for the lookups.” The agent may choose a lighter one for simple lookups.

**Follow them** in one line in the chat, such as “2 working, 1 done”. It opens the **Sub-agents** panel with each one's brief, work and answer, where you can also stop one. You cannot write to a sub-agent. Tell the main chat what it should know. You can do that while they work.

**They work on copies.** A sub-agent starts from the main chat's commit and draft as they are at that moment and keeps a draft of its own. When the reports are in, the main chat brings all changes into its own draft. Changes to different lines are merged, and where two changed the same lines the main agent writes the combined version. So there is one set of changes to look at and one branch to publish. Say so if you want them kept apart.

**Only your messages give permission.** A sub-agent changes files only if your message in the main chat asked for changes. What agents write to each other never starts an edit, a push or a Jira change.

The main chat goes on once every sub-agent has reported. If it was stopped or failed, the reports wait for your next message. A sub-agent that needs a decision asks the main chat and gets an answer at once. Six work at the same time (`AF_CHAT_SUBAGENTS`), and a chat can start 24. They do not count toward your limit of active chats and cannot start others. Stopping the main chat leaves them running. Archiving or deleting it takes them along once none is working.

## Side chats

Choose **Start side chat** from the menu of a chat, or **Side chat** in the panel, to ask something while the agent works. The answer rests on the chat's recent messages and progress. A side chat has no tools: it reads no files and changes nothing. A new tab in the panel lists the ones you had.

Ask for work and it writes a message for the main chat. **Send to main chat** sends it, **Keep here** does not. Each side chat has its own model, which starts as the main chat's.

## Share a chat

Select the share icon at the top, choose **Public** and copy the link. Everyone who can sign in to this deployment and has the link can read it. It appears in nobody's lists or search.

- **Read-only.** Others cannot reply and get no access to the chat itself.
- **A copy** of the chat up to its last finished turn. **Update shared copy** adds what came later and keeps the link.
- **Messages and answers only.** Files, documents, changes, commands, tool activity, memory, Jira requests, side chats and sub-agents' reports are left out.
- **Private**, or deleting the chat, ends the link for good. Sharing again makes a new one. Archiving leaves it on.

An answer can quote code that a reader has no access to. The service does not check that, so read the chat over first. Setup chats, reviews and sub-agents' chats cannot be shared.

## Give feedback

Select the thumbs next to the copy button under a response and choose **Good response** or **Bad response**. That is saved at once. The dialog that follows takes reasons and details, and you can close it. Select the thumb again to change, add to or remove what you said.

After a longer session, Boxes may ask above the message box how it is doing. It asks when a chat has five turns, or two that took 20 minutes together, and has no feedback yet. It leaves you alone for three days after asking, seven after an answer and 14 after a dismissal. Each browser keeps count for itself.

Feedback is stored in the `chat_feedback` table, for the operator to read with SQL. There is no page for it.

## Delete a chat

A chat stays until you delete it, archived or not. The web app only archives. Delete with [the API](workspace-api.md#routes), after stopping the chat and its sub-agents and settling a push whose result is not known.

- **What goes:** messages, answers, activity, files, drafts, documents, review questions, side chats, sub-agents, feedback and the shared link. This cannot be undone.
- **What stays:** branches, requests and comments on the code host, changes in Jira, and your memories and skills. A receipt of a comment that you posted in a review stays too, without its text.
- **What the operator decides:** how long database backups last, and what the model provider keeps of the messages, code and files it was sent.

## Connect GitLab

Where you sign in with a company account, GitLab is a plugin. Connect it in **Account → Settings → Plugins → GitLab**, by agreeing on GitLab's page. Chats then find the projects you can see there, read and change their code, and open merge requests, all as you. Without it, chats work with everything else.

You can also just ask. When a request needs GitLab, the answer ends with a **Connect GitLab** button. It leads to GitLab and back to the same chat, which then goes on with your request. **Not now** tells the agent to do without.

A chat whose own repositories are on GitLab, such as one in a project, cannot start without it. It asks for the account at once and keeps your request. The same happens when GitLab no longer accepts the account, because its token ran out or was revoked there.

Chats can also look up merge requests, wherever they were opened:

- “Which merge requests are open in group/project?”
- “Which merge requests wait for my review?”
- “Review group/project!42. What happens when two requests come at once?”
- “What is still unresolved in group/project!42, and why did its pipeline fail?”

The agent lists the merge requests of a project, or those in all projects that you opened, review or are assigned to. Of a single one it reads the description, discussions, approvals and pipeline, with filtered excerpts of the logs of up to three failed jobs, and the diff of the files it changes. Lines that may hold a credential are left out, and of a very large change it reads one file after the other. It always reads as you, never with a token that others share, so it sees what your GitLab account may see. Where the operator limits GitLab to some groups with `AF_SCM_GITLAB_GROUPS`, it reads only merge requests in those and in projects of your catalog. These lookups change nothing. The agent cannot look up issues, or comment on, approve or merge any of these merge requests. Sub-agents cannot look them up.

This also works where you sign in with GitLab. It does not where a deployment does all GitLab work with a token of its own.

**Disconnect** in Plugins removes the access. Your chats, branches and merge requests stay.

## Use Jira in chat

Connect it in **Account → Settings → Plugins → Jira**. **Demo · CODI** is a shared board at `/jira` that needs no Atlassian account, and everyone who can open it sees what you change there. For Jira Cloud you sign in to Atlassian and choose a site. **Setup required** means that [the operator has to configure it](agent-integrations.md#jira-cloud-plugin).

Then ask in any message. The agent turns to Jira when the request is about a ticket or other work there, and leaves it alone otherwise. You can still write `@Jira` to be explicit. A repository is not required.

- “What issues are assigned to me in the current sprint?”
- “Summarize WEB-42 and its recent comments. What still needs a decision?”
- “Create a bug in WEB for the search filters resetting on refresh.”
- “Add a comment to WEB-42 asking for a review, then move it to In Review.”

Once the agent has read something in Jira, the answer shows when it is complete, not as it is written: your access is checked again first.

The agent can search with JQL, read issues and comments, and look up people, projects and issue types. It can create issues, edit summaries, descriptions and assignees, comment, and move issues along their workflow. What it reads goes to the chat's model.

**Nothing changes in Jira before you say so.** The answer ends with what the agent proposes. Check the issue and the values, then choose the button, such as **Create now**. It sends a message for you, and typing “Create the issue in WEB.” does the same. The agent makes the change and answers with the link. Ask for something else to get a new proposal in place of the old one. If the agent cannot tell whether a change arrived, look in Jira before you repeat it.

**Disconnect** in Plugins removes the access. The chats and the changes in Jira stay. Side chats, sub-agents, setup, reviews and turns that only publish do not use Jira.

## Ask about many repositories

If your deployment keeps a [codebase index](codebase-index.md), chats know beforehand what is in all repositories that you can read. Ask in your own words:

- “Which repositories send emails to customers?”
- “What is payments-api, and who owns it?”
- “Which repositories have the endpoint `/limits/{id}` in their code?”
- “Which services are still on Spring Boot 2?”

The agent looks it up, then opens the files that matter and names them as sources. What it takes from the index alone, it says so, with the day the index is from. Usually that is last night. The index covers default branches, and it misses names that only exist at run time. It does not know which repositories depend on each other. The agent says so only where their files show it.

You need not do anything for it, and it shows you nothing that you may not read in GitLab or GitHub.

## Ask Codebase Analyst

If your deployment offers [Codebase Analyst](cloud-run.md#codebase-analyst), chats can ask it once per turn about code across repositories, also beyond those you selected. Try “Ask Codebase Analyst which services consume delivery fee events.” The agent then checks what it can in the files. The index can be older than a branch and can miss dependencies, so only files that the agent read itself appear as sources.

If your deployment shares the sign-in of the main site, sign in there and open Boxes, which connects by itself. Otherwise, or when the connection expired, use **Account → Connect Codebase Analyst**. Signing out disconnects it.

The service receives a short question that can name projects. Keep secrets out of your message. Side chats, project setup and reviews do not use it.

## Choose the deployment settings

These decide what chats may do and how much runs at once. [The runtime](pi-sdk.md) explains how the work is spread, and [Cloud Run](cloud-run.md) how to deploy.

| Setting                          | Default                         | Effect                                                                                                                                                                                               |
| -------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AF_CHAT_SHELL`                  | Off for `process`, otherwise on | Commands. Reading, editing and publishing work without them                                                                                                                                          |
| `AF_SANDBOX_PROVIDER`            | `docker`                        | Where commands run: `docker` for Docker or Podman (`AF_SANDBOX_RUNTIME`), [`cloud-run`](cloud-run.md#isolated-shell-commands-with-cloud-run-sandboxes), or `process` for the service's own container |
| `AF_SANDBOX_CLOUD_RUN_TEMPLATE`  | None                            | One template for every `cloud-run` sandbox. Unset, [the toolchain](environments.md#how-the-environment-is-chosen) decides                                                                            |
| `AF_SANDBOX_CLOUD_RUN_EGRESS`    | `false`                         | Network for `cloud-run` sandboxes: all that the service can reach, or nothing                                                                                                                        |
| `AF_CHAT_WORKSPACES`             | 8                               | Workspaces a process keeps, and edits, commands and publications at the same time                                                                                                                    |
| `AF_CHAT_WORKSPACE_IDLE_MINUTES` | 30                              | When an unused workspace is removed. It goes sooner when room is needed                                                                                                                              |
| `AF_VERIFY_TIMEOUT_SECONDS`      | 300                             | The time for each setup command                                                                                                                                                                      |
| `AF_CONVERSATION_MAX`            | 8                               | Model turns at the same time, across all processes                                                                                                                                                   |
| `AF_USER_MAX_ACTIVE_TASKS`       | 5                               | Chats at work per person                                                                                                                                                                             |
| `AF_WORKER_MAX_ATTEMPTS`         | 3                               | How often an interrupted turn is taken up again                                                                                                                                                      |
| `AF_CHAT_SUBAGENTS`              | 6                               | [Sub-agents](#sub-agents) one chat has at work. `0` turns them off. Each counts as a model turn                                                                                                      |
| `AF_CHAT_AUTO_PUBLISH`           | `true`                          | The agent pushes while it works when the user's message asked for it. `false` always waits for the button                                                                                            |
| `AF_SCM_GIT_MODE`                | `read-write`                    | `read-only` turns off publishing to GitHub and plain Git                                                                                                                                             |
| `AF_SCM_GITLAB_MODE`             | `read-write`                    | `read-only` turns off publishing to GitLab and writing in reviews                                                                                                                                    |
| `AF_CHAT_WEB`                    | `true`                          | Chats can read public web pages                                                                                                                                                                      |
| `AF_CHAT_WEB_PROXY`              | `false`                         | Lets them do that through the service's proxy. See below                                                                                                                                             |
| `AF_SUGGESTIONS_MINUTES`         | 2                               | Minutes between looks at people's open requests for [suggestions](projects.md#suggestions-from-your-open-requests). `0` turns them off                                                               |
| `AF_SUGGESTION_MODEL`            | `AF_AUTHOR_MODEL`               | The model that judges what is new on those requests                                                                                                                                                  |
| `AF_CODEBASE_INDEX`              | `true`                          | Chats can use the [codebase index](codebase-index.md), once its job has filled it                                                                                                                    |
| `AF_GITLAB_REVIEWS`              | `false`                         | [GitLab reviews](gitlab-reviews.md)                                                                                                                                                                  |
| `AF_TRANSCRIPTION_MODEL`         | None                            | [Dictation](cloud-run.md#dictation)                                                                                                                                                                  |
| `AF_TICKET_PATTERN`              | A Jira key, such as `WEB-42`    | How a ticket looks. One in the first message starts the chat's title                                                                                                                                 |

**`process` is for trusted development only.** Commands run with the service's files, network and identity, so code from any repository, its setup and its dependencies can reach the service's credentials. It needs both `AF_CHAT_SHELL=true` and `AF_DEPLOYMENT_ENV=dev`. With containers, limit the network and keep credentials and shared writable volumes out of them.

**Web pages.** The tool reads text from addresses the model already knows. It does not search the web. It checks every redirect, connects to public addresses only and returns up to 12,000 characters of a page. Commands have a network policy of their own.

**Behind a proxy it is off,** because the proxy resolves names itself and the service cannot tell which address it reaches. `AF_CHAT_WEB_PROXY=true` accepts that. Use it only if the proxy refuses internal destinations. The service still refuses IP addresses, internal names, hosts in `NO_PROXY` with their subdomains, and names that it resolves to a private address. Pages never go around the proxy.
