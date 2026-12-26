import { describe, expect, it } from "vitest";
import { findTicket, taskTitle } from "../src/pipeline/ticket";

describe("findTicket", () => {
  it("finds the first Jira key, in the order the texts are given", () => {
    expect(findTicket(["Fix the upload retry for AIC-1234, see also AIC-99"])).toBe("AIC-1234");
    expect(findTicket(["no ticket here", "follow-up for PAY-7"])).toBe("PAY-7");
  });

  it("does not take names of standards for tickets", () => {
    expect(findTicket(["Read it as UTF-8 and hash with SHA-256, per RFC-7231 and ISO-8601"])).toBe(
      null,
    );
  });

  it("uses a configured pattern, and the default when it is broken", () => {
    expect(findTicket(["AIC-1 and #42"], "#\\d+")).toBe("#42");
    expect(findTicket(["AIC-1"], "(")).toBe("AIC-1");
  });
});

describe("taskTitle", () => {
  it("uses the first meaningful line and preserves acronyms", () => {
    expect(taskTitle("AIC-42\n\n### please fix API retries.", "AIC-42")).toBe(
      "AIC-42 - Fix API retries",
    );
    expect(taskTitle("fix API retries (#42)", "#42")).toBe("#42 - Fix API retries");
    expect(taskTitle("/plan fix API retries", null)).toBe("Fix API retries");
    expect(taskTitle("API retries", null)).toBe("API retries");
  });

  it("drops a commit header and the ticket, wherever they stand", () => {
    expect(taskTitle("feat(api): AIC-12 - add retry", "AIC-12")).toBe("AIC-12 - Add retry");
    expect(taskTitle("[AIC-12] add retry", "AIC-12")).toBe("AIC-12 - Add retry");
    expect(taskTitle("Add retry [AIC-12] to uploads", "AIC-12")).toBe(
      "AIC-12 - Add retry to uploads",
    );
    expect(taskTitle("fix!: stop retrying", null)).toBe("Stop retrying");
  });

  it("shortens a long line and has nothing to say about an empty one", () => {
    expect(taskTitle("a".repeat(200), null)).toBe("A" + "a".repeat(118) + "…");
    expect(taskTitle("\n  \n", null)).toBe("");
  });
});
