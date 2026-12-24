import { expect, it } from "vitest";
import { chatTurnSchema, type ChatFile } from "../src/chat";

const text = { kind: "text", name: "code.ts", text: "  const n = 1;\n" } as const;
const image = { kind: "image", name: "file.jpg", png: "A".repeat(80) } as const;
const parse = (files: ChatFile[]) =>
  chatTurnSchema.safeParse({ intent: "ask", attachment: { kind: "files", files } });

it("preserves file whitespace and accepts a mixed set at the file count limit", () => {
  const files = [text, text, text, image, image, image];
  expect(parse(files).data?.attachment).toEqual({ kind: "files", files });
  expect(parse([...files, image]).success).toBe(false);
});

it("allows six individually bounded images even above the old combined limit", () => {
  const photos = Array<ChatFile>(6).fill({ ...image, png: "A".repeat(2_000_000) });
  expect(parse(photos).success).toBe(true);
  expect(parse([...photos, image]).success).toBe(false);
});

it("bounds each turn and rejects invalid names, empty documents and corrupt encodings", () => {
  for (const files of [
    [],
    [{ ...text, name: "../file" }],
    [{ ...text, name: "x\u202efile" }],
    [{ ...text, text: "   " }],
    [{ ...text, text: "a".repeat(48000) }, text],
    [{ ...text, firstPagePng: "A".repeat(200004) }],
    [{ ...text, firstPagePng: "!".repeat(80) }],
    [{ ...image, png: "A".repeat(2000004) }],
    [{ ...image, png: "!".repeat(80) }],
  ])
    expect(parse(files).success).toBe(false);
});

it("keeps files separate from approval and automatic repository selection", () => {
  const attachment = { kind: "files", files: [text] };
  expect(
    chatTurnSchema.safeParse({ intent: "edit", approvedPlanId: crypto.randomUUID(), attachment })
      .success,
  ).toBe(false);
  expect(chatTurnSchema.safeParse({ intent: "ask", autoSelect: true, attachment }).success).toBe(
    false,
  );
});
