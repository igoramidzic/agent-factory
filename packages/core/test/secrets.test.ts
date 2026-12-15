import { describe, expect, it } from "vitest";
import { createSecretBox } from "../src/secrets";

describe("secret box", () => {
  const box = createSecretBox("a key that is long enough");

  it("opens what it sealed, and nothing sealed under another key", () => {
    const sealed = box.seal("glpat-example");
    expect(box.open(sealed)).toBe("glpat-example");
    expect(createSecretBox("another key, also long").open(sealed)).toBeNull();
  });

  it("refuses a value whose authentication tag was cut short", () => {
    // Node 24 checks only as many tag bytes as it is given, unless told the length.
    const [version, iv, tag, body] = box.seal("glpat-example").split(".");
    const short = Buffer.from(tag!, "base64url").subarray(0, 4).toString("base64url");
    expect(box.open([version, iv, short, body].join("."))).toBeNull();
  });
});
