# Coding in chat

Open **New chat** and type a question or request at the bottom of the screen. Press Enter to send or Shift+Enter for another line. Find past chats in the sidebar or search for them with ⌘K or Ctrl+K.

## Environments and repositories

Open **Environment** above the message box. Search by environment name or repository and choose a result with the mouse or the arrow keys and Enter. **New environment** opens guided setup. **Manage environments** opens the full editor. See [working across repositories](saved-environments.md#work-across-repositories) for choosing multiple edit targets.

For a one-off chat, choose **Add repositories**. The first selection is the working repository for changes, checks and publication. Select up to four more for read-only comparison. Leave both selectors empty to ask a general question.

Both selectors disappear after the first message. Start another chat to change the selection. Expand **Worked for** above a reply to see its sources. Select a file to open the highlighted passages, or expand the tool count to see individual calls.

**By environment** groups chats across versions of the same saved environment. Renaming it updates the group label. After deletion the group uses the latest available name in chat history. Open **Other chats** for setup, direct repository and general chats, including chats previously organized in project folders. Search and **Load older chats** also reach earlier conversations. Grouping never changes a chat's permissions or launch settings.

## Sending a message

Use the same text box for questions, planning and requests for changes. General conversations use only your messages. In a repository chat, the assistant can inspect authorized code and use the tools enabled by the deployment. Ask directly to implement a change or run checks. Editing requires an explicit request. Review the draft in **Changes** before confirming publication.

When a reply finishes, the empty message box may suggest a short follow-up. Press **Tab** to insert it, then edit it or press Enter to send. Clearing the box brings the suggestion back. Press Escape while the box is empty to dismiss it.

Messages sent while work is running steer the current turn. Stop work, review any partial edits and send new guidance to resume. A previously saved plan can still offer **Implement this plan** when it matches the current draft.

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

Deploy matching API and conversation workers together before offering the new controls. An older worker cannot enforce a requested mode. Apply migrations through [0033](../packages/db/migrations/0033_workspace_route.sql) for workspace routing. The catalog advertises `chatWorkspace` for optional repository selection, `workspaceEnvironments` for saved environments, plus `chatModes` and `imageModels`. Each conversation request can carry a `turn` with `intent`, an optional `attachment` or an approved plan ID, and a separate request ID for safe retry. A mode change, attachment or approval requires an idle chat. Older API clients can omit the turn. Once a chat uses explicit modes, omitting one on a new turn defaults to Ask.

The web composer uses chat whenever available. On older servers without chat, the composer warns that repository settings may allow automatic publication. An unsent chat prompt stays blocked if chat support disappears. Existing task integrations retain their API behavior.

[Project and repository test](../apps/api/test/chat-workspace.test.ts) · [PostgreSQL test](../apps/api/test/chat-turn.test.ts) · [Repository and plan tests](../packages/core/test/repository.test.ts) · [Chat controls](../apps/web/test/chat-turn.test.tsx) · [Navigation](../apps/web/test/workspace.test.tsx) · [Scroll restoration](../apps/web/test/follow-latest.test.tsx)
