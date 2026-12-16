import { describe, expect, it } from "vitest";
import {
  branchName,
  commitMessage,
  conventionalHeader,
  findTicket,
  parseTitle,
  taskTitle,
} from "../src/pipeline/conventional";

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
    expect(taskTitle("API retries", null)).toBe("API retries");
  });
});

describe("parseTitle", () => {
  it("takes apart a whole header the agent wrote instead of a subject", () => {
    expect(parseTitle("feat(api): AIC-12 - Add retry", "AIC-12")).toEqual({
      type: "feat",
      scope: "api",
      subject: "Add retry",
    });
    expect(parseTitle("[AIC-12] add retry", "AIC-12").subject).toBe("add retry");
    expect(parseTitle("Add retry")).toEqual({ type: null, scope: null, subject: "Add retry" });
  });
});

describe("conventionalHeader", () => {
  it("puts type, scope and ticket in front of a commitlint-friendly subject", () => {
    expect(
      conventionalHeader({ type: "feat", scope: "api", subject: "Add retry.", ticket: "AIC-1234" }),
    ).toBe("feat(api): AIC-1234 - add retry");
    expect(
      conventionalHeader({ type: "fix", scope: null, subject: "README typo", ticket: null }),
    ).toBe("fix: README typo");
  });

  it("stays within 100 characters", () => {
    const header = conventionalHeader({
      type: "refactor",
      scope: "core",
      subject: "x".repeat(200),
      ticket: "AIC-1",
    });
    expect(header.length).toBeLessThanOrEqual(100);
    expect(header.endsWith("…")).toBe(true);
  });
});

describe("commitMessage", () => {
  it("adds the ticket as a footer before the trailers", () => {
    expect(
      commitMessage({
        header: "feat: AIC-1 - add x",
        body: "- Adds x.",
        ticket: "AIC-1",
        trailers: { "Requested-by": "Igor" },
      }),
    ).toBe("feat: AIC-1 - add x\n\n- Adds x.\n\nRefs: AIC-1\nRequested-by: Igor");
  });
});

describe("branchName", () => {
  it("is the prefix, the ticket and the subject", () => {
    expect(
      branchName("codi-boxes/", {
        ticket: "AIC-1234",
        subject: "Add retry to uploads",
        taskId: "t",
      }),
    ).toBe("codi-boxes/AIC-1234-add-retry-to-uploads");
    expect(branchName("codi-boxes/", { ticket: null, subject: "Add retry!", taskId: "t" })).toBe(
      "codi-boxes/add-retry",
    );
    expect(branchName("codi-boxes/", { ticket: null, subject: "???", taskId: "0123456789" })).toBe(
      "codi-boxes/01234567",
    );
  });
});
