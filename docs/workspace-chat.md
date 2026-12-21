# Coding in chat

Open **New chat** and type a question or request at the bottom of the screen. Press Enter to send or Shift+Enter for another line. Find past chats in the sidebar or search for them with ⌘K or Ctrl+K.

## Environments and repositories

Leave **Default environment** selected and ask a question such as “Which repository calculates delivery fees?” You can also chat without mentioning code. Boxes can search your catalog and connected repositories, then inspect committed files in up to five repositories per turn. Search results can be partial. Browsing starts no box and leaves your working repository unset.

For a direct request such as “Add a unit test to billing-api”, the model can select a repository from your current message. The service checks for one exact match, verifies write access and pins the revision before work starts. Questions leave the repository unset. If the match is unclear, wait for the reply, then select **Work in** beside a suggested repository or use **Choose repository** to find one and confirm it. **Work in … and continue** also sends your last request again to start work. **Work in** alone lets you write the next message. The working repository stays fixed for that chat. Start a new chat to switch.

Expand **Worked for** above a reply to see its sources. Select a file to open the highlighted passages, or expand the tool count to see individual calls.

For a [saved setup or multiple edit targets](saved-environments.md#work-across-repositories), open **Default environment** before sending your first message. Search by environment or repository, or select **Create environment**.

**By environment** groups chats across versions of the same saved environment. Renaming it updates the group label. After deletion the group uses the latest available name in chat history. Open **Other chats** for setup, direct repository and general chats, including chats previously organized in project folders. Search and **Load older chats** also reach earlier conversations. Grouping never changes a chat's permissions or launch settings.

## Use Jira in chat

Open **Account → Settings → Plugins → Jira → Connect**. If the card says **Demo · CODI**, choose **Connect demo**. This uses the shared board at `/jira` without an Atlassian account. Try `@Jira Summarize CODI-101 and add a comment asking for a review.` Confirm the proposed comment and open the issue link to check it. Everyone with access to the board can see the change. The demo supports [common filters](agent-integrations.md#jira-demo) and has no sprints.

For Jira Cloud, review what Boxes can read and change, continue to Atlassian, and authorize the site you use. Check the connected site in Settings. If you see **Setup required**, the API needs [Jira Cloud configuration](agent-integrations.md#jira-cloud-plugin).

Type `@` and select **Jira** or type `@Jira` directly in a new or existing chat. Include it in each request that needs Jira. A repository is optional.

- `@Jira What issues are assigned to me in the current sprint?`
- `@Jira Summarize WEB-42 and its recent comments. What still needs a decision?`
- `@Jira Create a bug in WEB for the search filters resetting on refresh.`
- `@Jira Add a comment to WEB-42 asking for a review, then move it to In Review.`

Jira receives the searches and issue requests. The chat model sees relevant results. Only ask for information you can share with it. You can search by JQL, inspect issues and comments, look up people, projects and issue types, create issues, edit summaries and descriptions, change assignments, comment and use available workflow transitions. Some projects require additional fields that you must complete in Jira.

Review the exact site, issue and proposed values. Choose **Confirm** or **Dismiss** for each change before continuing the chat. Pending changes expire on the next turn. After a successful write, follow the issue link to check the result. If delivery is uncertain, check Jira first to avoid a duplicate. A new mention while a reply is running queues a separate request. Plan turns only read. Side chats, setup, Reviews and publication preparation do not use the plugin.

Choose **Disconnect** in Plugins to forget this account's grant. Existing chat history and changes already sent to Jira stay in place.

## Ask Codebase Analyst

If your deployment offers [Codebase Analyst](cloud-run.md#codebase-analyst), sign in with GitLab. If your deployment shares the main site’s sign-in, sign in there first and open Boxes. Analyst connects in the background. If the connection expires, reopen Boxes to try again. If automatic sign-in fails or your deployment uses a dedicated sign-in, choose **Account → Connect Codebase Analyst** and sign in with the same verified email. Signing out of Boxes clears the connection for that session.

In **Default environment**, try “Ask Codebase Analyst which services consume delivery fee events.” In a saved environment, try “Which other repositories would a change to this API affect?” Chat can consult the index once per turn and check the findings against files it can read. **Worked for** shows when it used Analyst. Indexed results can lag behind a branch or omit dependencies. Only inspected files can appear as verified file citations.

The search can reach beyond your selected repositories, subject to the Analyst service's permissions. It leaves your working repository and edit permissions unchanged. The service receives a short question that can include project names. Keep secrets out of requests. The tool is unavailable in side chats, environment setup and Reviews.

## Sending a message

Use the same text box for questions, planning and requests for changes. After selecting a working repository, ask directly to implement a change or run checks. These actions depend on your permissions and the tools enabled by the deployment. Review the draft in **Changes** before confirming publication.

In **Default environment** and saved environments with **Public packages**, the runner may [download public dependencies](runners.md#public-dependencies) listed in the original commit before checks. Registries can see package names and versions. For private packages, choose a saved environment with **Offline only** before starting the chat. Tests run offline.

If the project declares PostgreSQL or Redis in Compose or CI, or its dependencies and test settings indicate a need, [supported workers](runners.md#automatic-test-services) start them automatically. The command card shows which services started. Tests can use `TEST_DATABASE_URL` or `DATABASE_URL` and `TEST_REDIS_URL` or `REDIS_URL`. Each command starts with empty stores. Ask for migrations and tests in the same command when a project needs a schema. Plain Git publication checks use separate stores for the base and draft. GitHub and GitLab previews reuse results from matching chat commands. Repository CI can run additional checks after the push.

When a reply finishes, the empty message box may suggest a short follow-up. Press **Tab** to insert it, then edit it or press Enter to send. Clearing the box brings the suggestion back. Press Escape while the box is empty to dismiss it.

Messages sent while work is running steer the current turn. Stop work, review any partial edits and send new guidance to resume. A previously saved plan can still offer **Implement this plan** when it matches the current draft.

## Reference a file

Type `@` at the start of a word to see suggestions grouped by type. File search starts when you type part of a name or path after `@`. Use ↑ and ↓ to choose a match and Enter or Tab to insert it, or click the file. Press Escape to leave what you typed unchanged.

The selected file appears as a chip. Hover over its name to see the full path, or keep typing to add more text and files. Press Backspace once just after a chip to remove it. Undo with Cmd+Z or Ctrl+Z.

Search uses the chat’s selected repositories or the current environment. Without a selection it uses the accessible catalog. For catalogs with more than eight repositories, choose a repository first. Selecting a file leaves the working repository unchanged. The agent receives the path, such as `@"src/checkout.ts"` for the working repository or `@"DEV/payments/src/fees.ts"` for another source, and can inspect it with its usual access.

## Slash commands

Type `/` at the start of a message to see the commands for that chat. Keep typing to filter them, then use ↑ and ↓ to highlight a command and Enter to run it. You can also click a command. Press Escape to keep the text in the message box.

Use `/changes` to view edits, `/copy-link` to copy the chat link, or `/model` to open model settings when available. Use `/stop` while work is running. Once it stops, `/archive` removes the chat from Recents. Choose **Undo** to restore the chat and return to it. Use `/new` to start a chat.

## Side chats

Choose **Start side chat** from the chat options menu, or open the panel and select **Side chat** beside **Changes**. Ask a question while the main task keeps working. Each answer uses the task’s recent messages and progress, plus the earlier exchanges in that side chat. The model has no tools and cannot inspect files, edit code or run commands.

A new side chat starts with the main chat’s model and thinking level. Select the model below the side chat input to change either setting for that chat alone. Reopening a side chat restores the settings used for its last reply.

If you ask for work, read the proposed message and select **Keep here** or **Send to main chat**. Only the approved message goes into the main chat, where the usual permissions and visibility apply. Select **From side chat** on that message to reopen the discussion. The history menu in the panel lists your other side chats for the task.

## Changing models

Select the model beside **Send** to choose another model for this chat. A preview appears above the composer. Choose the original model again to undo the switch before sending. Once you send, a line above the message records the switch. Hover over the information icon, focus it or tap it to learn how switching can affect earlier context.

Use **Default** to slide through recommended combinations of model and thinking effort. Choose a specific model to adjust only its **Thinking** level. Select **Default** again to return to the recommended set. If a reply is in progress when you change either setting, Enter queues your message for the next turn. The current reply continues with its original settings. Queued messages share one turn and use the last settings selected in the queue. Removing a queued message or sending it as steering also removes its settings from the queue.

## Attaching context

The web composer accepts text only. API clients can still send a validated source range, excerpt or reviewed screenshot on compatible models. The service clears the attachment after the turn ends. An answer may discuss supplied information. Review it before sharing.

## Compatibility

Deploy matching API and conversation workers together before offering the new controls. An older worker cannot enforce a requested mode. Apply migrations through [0037](../packages/db/migrations/0037_analyst_sessions.sql) for workspace routing, package access and Analyst sessions. The catalog advertises `chatWorkspace` for chat, `workspaceEnvironments` for saved environments, plus `chatModes` and `imageModels`. Each conversation request can carry a `turn` with `intent`, an optional `attachment` or an approved plan ID, and a separate request ID for safe retry. A mode change, attachment or approval requires an idle chat. Older API clients can omit the turn. Once a chat uses explicit modes, omitting one on a new turn defaults to Ask.

New chat requires saved environment support. If the API is incompatible, the composer keeps the unsent prompt and blocks submission. Existing background task integrations retain their API behavior.

[Project and repository test](../apps/api/test/chat-workspace.test.ts) · [PostgreSQL test](../apps/api/test/chat-turn.test.ts) · [Repository and plan tests](../packages/core/test/repository.test.ts) · [Chat controls](../apps/web/test/chat-turn.test.tsx) · [Navigation](../apps/web/test/workspace.test.tsx) · [Scroll restoration](../apps/web/test/follow-latest.test.tsx)
