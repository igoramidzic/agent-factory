import { describe, expect, it } from "vitest";
import { initialState, parseState } from "../src";

describe("the stored state of a chat", () => {
  it("starts a chat that has none yet", () => {
    expect(parseState(null)).toEqual(initialState());
    expect(parseState({})).toEqual(initialState());
  });

  it("reads a chat whose last turn asked for a plan as one that asked a question", () => {
    expect(parseState({ ...initialState(), intent: "plan" }).intent).toBe("ask");
    expect(parseState({ ...initialState(), intent: "edit" }).intent).toBe("edit");
    expect(parseState(initialState()).intent).toBeUndefined();
  });

  it("reads a waiting message without an attachment of a kind that is gone", () => {
    const attachment = { kind: "excerpt", text: "const fee = 0.029;" };
    expect(parseState({ ...initialState(), attachment }).attachment).toBeUndefined();
    const files = [{ kind: "text", name: "notes.txt", text: "Example" }];
    const attached = parseState({ ...initialState(), attachment: { kind: "files", files } });
    expect(attached.attachment).toEqual({ kind: "files", files });
  });

  it("keeps what another build stored beside it", () => {
    const newer = { ...initialState(), fromAnotherBuild: { kept: true } };
    expect(parseState(JSON.parse(JSON.stringify(newer)))).toMatchObject(newer);
  });
});
