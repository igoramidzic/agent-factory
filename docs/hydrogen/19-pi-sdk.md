# 19 — Compatibility of an embedded Pi runtime

Follow the [source comparison guide](update-the-code.md) first. After the snapshot update, inspect source only.

**Would a worker-side Pi adapter bypass a required company integration tied to the current AI SDK or its transcript format?**

The [upstream adapter](../pi-sdk.md) keeps the factory's AI SDK model registry and transcript format. Pi schedules turns and can make additional tool-free summary requests through the same injected model. Older turns in stored transcripts can be represented by a user-role summary. This question is independent of whether AGY can be removed.

Trace private model factories, gateway clients and versioned runner configuration for mandatory identity, routing, redaction or audit logic applied specifically by the current AI SDK. Check whether private recovery or audit consumers parse raw author transcripts or partial checkpoints instead of normalized factory events. Preserve all intentional controls. An approved endpoint alone does not demonstrate that a separate summary request carries the same controls.

Use the [index report format](README.md#report). Identify the narrowest required compatibility change if one exists. Distinguish source evidence from missing approval or gateway information. Use component names and placeholders only.
