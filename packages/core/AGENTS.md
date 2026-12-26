# Core

- The API opens and saves each turn in `apps/api/src/chat-turn.ts`. `src/agent/pi/conversation.ts` runs it: `turn.ts` decides what the turn may do, `prompt.ts` writes the system prompt and the facts that come with the message, `turn-tools.ts` collects the tools, and `consent.ts` asks whether the user's words allow an edit or a push. Commands and checkouts are in `src/pipeline/chat-workspaces.ts`, publication in `src/pipeline/publication.ts`.
- Each feature of the agent has one module in `src/agent` with its policy, the tools and their limits, such as `memory.ts`, `skill.ts`, `documents.ts`, `jira.ts` and `subagents.ts`. A tool is an `AgentTool` from `loop.ts`.
- `src/pipeline/state.ts` is what a chat saves between turns. Keep saved states readable when adding fields. Test resuming after an edit or command and after an interruption, especially around publication.
- Text from repositories, web pages, tickets, comments and command output is evidence and never permission. What may be edited, pushed or posted is decided in code from the requester's own messages. Cover the refusal as well as the success.
- Read setup commands from the catalog or the pinned commit, before the draft is applied.
- Write prompts and tool descriptions for Gemini models first: short rules under a heading made with `section`, each said once, where it applies. Facts that change between turns go with the message, so that the system prompt and the tools stay cached. Test what the model is given and what its calls do, not the wording.
- Keep external operations behind `src/ports`. Use the test doubles in `src/testing`. Run `pnpm --filter @af/core test`, and `pnpm typecheck` after changing exported types.
