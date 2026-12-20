# Coding in chat

Open **New chat** and send a question from the bottom of the screen. Find past chats in the sidebar or open **Task board** from the command palette for earlier results and suggestions. You can choose a project and repositories below the message box, or leave both empty. The same URL holds the requests, activity, answers, draft and publication history. Running chats keep working while you switch projects. The sidebar shows which chats need an answer. Returning to an earlier passage restores your scroll position in the current tab.

## Projects and repositories

Use **New project** in the sidebar to create a personal folder. Start a chat with the plus button beside the project or select **Project** below the composer. Use the folder action on a chat to move it. Renaming or deleting a project preserves its chats. Unfiled chats appear under their working repository or **No repository**. Projects never grant access or automatically attach code.

With no repository, Ask uses your messages and any supplied excerpt or supported screenshot. It has no repository tools, command runner or publication access. For a code question, choose **Add repositories**. You can do this in a new chat or after a turn finishes, on the same URL.

The first selection is the working repository. It controls the draft, structured plans, checks and publication. Add up to four read-only repositories to compare implementations. Select the repository count to review the list. Saving the first working repository fixes that choice for this chat. Start a new chat to change the working repository. You can add or remove read-only sources between turns. A change invalidates the previous plan for approval. Previous messages and citations stay in the history.

A source reference such as `DEV/lib//src/index.ts:4` identifies the additional repository and inspected line. Expand **Sources** for the commit. Removing a source stops new reads from it. If access to a selected source expires, remove it or restore access before trying again.

## Sending a message

| Action              | What happens                                                                                                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ask                 | Read committed code or the current draft, including applicable repository guidance. Answer with references to inspected lines.                                                               |
| Plan                | Use the same read tools. Return proposed changes, affected files, tradeoffs, tests and open questions. Choose **Revise plan** and send more information to get a new version.                |
| Implement this plan | On an editable repository, start an Edit turn tied to the latest completed plan. Review the resulting changes before publishing.                                                             |
| Edit                | Request an edit directly or run checks. Commands and edits require a compatible isolated runner. Where editing is unavailable, **Run checks** offers temporary command execution if enabled. |
| Send while working  | Steer the current turn. Its permissions stay fixed. A message arriving during completion can start a follow-up.                                                                              |
| Stop and resume     | Stop work, review any partial edits in Changes, then send new guidance or resume. An interrupted plan cannot authorize implementation.                                                       |

Ask and Plan have no shell, executable setup, editing or publication tools. They can run while every box is busy. A plan alone grants no authority. The service checks the plan ID, turn, commit and draft revision and digest under the task lock. An older tab cannot approve a superseded plan.

The last structured plan, historical selection, open questions, repository pin and current draft survive model history compaction. The context meter shows compaction. The event stream retains the original conversation for replay. Opening another chat never loads its transcript into the current model request.

## Attaching context

Attach one item per turn, before sending. Review what you share with the selected model.

- **Source lines** reads the repository path at the chat revision, including the current draft overlay and applicable guidance. Enter a range of up to 200 lines. Leaving the last line blank selects up to 200 lines from the first line. A blocked path, symlink, missing file, unreadable range or oversized selection fails closed.
- **Paste text** accepts up to 8,000 characters. The API rejects common credential patterns and unexpected control characters. Remove secrets yourself before sending.
- **Screenshot** accepts PNG or JPEG files up to 5 MB. The browser redraws the image as a small PNG, removes metadata and requires confirmation after preview. Crop large screenshots if encoding exceeds 180,000 base64 characters. The API validates the PNG and checks the configured model against known image input capabilities. There is no OCR or automatic visual redaction. For unsupported models, paste a sanitized excerpt.

Unsent text and mode stay in a browser draft scoped to the user and chat. Attachments stay in memory until submission or navigation. The service retains the current attachment in task state for recovery while the turn is active, then clears it at completion, failure or cancellation. The attachment payload is excluded from browser storage, events, saved model transcripts, edit classification and publication fields. Answers can still discuss supplied information. Review them before copying anything into a public description.

## Compatibility

Deploy matching API and conversation workers together before offering the new controls. An older worker cannot enforce a requested mode. Apply [0028](../packages/db/migrations/0028_chat_projects.sql) for projects. The catalog advertises `chatWorkspace` for optional repository selection and projects, plus `chatModes` and `imageModels`. Each conversation request can carry a `turn` with `intent`, an optional `attachment` or an approved plan ID, and a separate request ID for safe retry. A mode change, attachment or approval requires an idle chat. Older API clients can omit the turn. Once a chat uses explicit modes, omitting one on a new turn defaults to Ask.

The web composer uses chat whenever available. On older servers without chat, the composer warns that repository settings may allow automatic publication. An unsent chat prompt stays blocked if chat support disappears. Existing task integrations retain their API behavior.

[Project and repository test](../apps/api/test/chat-workspace.test.ts) · [PostgreSQL test](../apps/api/test/chat-turn.test.ts) · [Repository and plan tests](../packages/core/test/repository.test.ts) · [Chat controls](../apps/web/test/chat-turn.test.tsx) · [Navigation](../apps/web/test/workspace.test.tsx) · [Scroll restoration](../apps/web/test/follow-latest.test.tsx)
