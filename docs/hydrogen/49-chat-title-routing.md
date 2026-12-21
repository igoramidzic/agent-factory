# 49 — Chat title routing

Follow the [source comparison guide](update-the-code.md) first. The snapshot must include [title generation for conversations](../../apps/api/src/app.ts) and the [chat model default](../../apps/api/src/bootstrap.ts).

**Does a company service override route private chat prompts to a model approved only for background tasks?**

New chats use the opening chat model for a separate title request by default. An explicit `AF_TITLE_MODEL` now receives up to 4,000 opening prompt characters from chats as well as background tasks. The request excludes attachments and replies. The value `off` disables both.

Compare versioned service settings and private model routing rules. Preserve deliberate restrictions. Report the smallest change needed if an override conflicts with those rules, or identify the missing source if approval cannot be determined from code.
