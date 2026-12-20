# Coding in chat

Open **New chat** and type a question or request at the bottom of the screen. Press Enter to send or Shift+Enter for another line. Find past chats in the sidebar or open **Task board** from the command palette for earlier results and suggestions.

## Projects and repositories

Use **New project** in the sidebar to create a personal folder. Start a chat using the plus button beside its name or select **Project** above the message box. Leave the project empty for an unfiled chat. The first message fixes the project. Deleting a folder keeps its chats and history.

Choose **Add repositories** before sending if the conversation needs code. The first selection is the working repository for changes, checks and publication. Select up to four more for read-only comparison. Project folders never grant repository access.

Both selectors disappear after the first message. Start another chat to use a different project or repository selection. A source reference such as `DEV/lib//src/index.ts:4` identifies an additional repository and line. Expand **Sources** for the commit.

## Sending a message

Use the same text box for questions, planning and requests for changes. General conversations use only your messages. In a repository chat, the assistant can inspect authorized code and use the tools enabled by the deployment. Ask directly to implement a change or run checks. Editing requires an explicit request. Review the draft in **Changes** before confirming publication.

Messages sent while work is running steer the current turn. Stop work, review any partial edits and send new guidance to resume. A previously saved plan can still offer **Implement this plan** when it matches the current draft.

## Attaching context

The web composer accepts text only. API clients can still send a validated source range, excerpt or reviewed screenshot on compatible models. The service clears the attachment after the turn ends. An answer may discuss supplied information. Review it before sharing.

## Compatibility

Deploy matching API and conversation workers together before offering the new controls. An older worker cannot enforce a requested mode. Apply [0028](../packages/db/migrations/0028_chat_projects.sql) for projects. The catalog advertises `chatWorkspace` for optional repository selection and projects, plus `chatModes` and `imageModels`. Each conversation request can carry a `turn` with `intent`, an optional `attachment` or an approved plan ID, and a separate request ID for safe retry. A mode change, attachment or approval requires an idle chat. Older API clients can omit the turn. Once a chat uses explicit modes, omitting one on a new turn defaults to Ask.

The web composer uses chat whenever available. On older servers without chat, the composer warns that repository settings may allow automatic publication. An unsent chat prompt stays blocked if chat support disappears. Existing task integrations retain their API behavior.

[Project and repository test](../apps/api/test/chat-workspace.test.ts) · [PostgreSQL test](../apps/api/test/chat-turn.test.ts) · [Repository and plan tests](../packages/core/test/repository.test.ts) · [Chat controls](../apps/web/test/chat-turn.test.tsx) · [Navigation](../apps/web/test/workspace.test.tsx) · [Scroll restoration](../apps/web/test/follow-latest.test.tsx)
