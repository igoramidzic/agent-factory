import type { EventDto } from "@af/core";
import { describe, expect, it } from "vitest";
import {
  defaultContext,
  eventRenderer,
  formatAge,
  renderCatalog,
  renderEvent,
  renderOutcome,
  renderTaskDetail,
  renderTaskList,
  truncate,
} from "../src/render";
import { colorStyle } from "../src/style";
import { ev, makeTask } from "./fixtures";

const ctx = { ...defaultContext, width: 80 };

describe("eventRenderer", () => {
  const said = (seq: number, text: string, more = {}) =>
    ev(seq, "agent.message", { role: "author", messageId: "answer-1", text, ...more });
  const render = (...events: EventDto[]) => events.flatMap(eventRenderer(ctx));
  const cancelled = ev(9, "task.cancelled", { reason: "by request" });

  it("shows the answer so far when its turn ends without one", () => {
    expect(render(said(1, "The tax is "), said(2, " "), said(3, "20 %.\nIt"), cancelled)).toEqual([
      "| The tax is  20 %.",
      "| It",
      "Cancelled: by request",
    ]);
    const failed = ev(9, "task.failed", { error: "The model is not available." });
    expect(render(said(1, "The tax"), failed)).toEqual([
      "| The tax",
      "Failed: The model is not available.",
    ]);
    expect(render(cancelled)).toEqual(["Cancelled: by request"]);
  });

  it("says nothing twice", () => {
    const whole = ev(3, "task.completed", { summary: "The tax is 20 %." });
    expect(render(said(1, "The tax"), said(2, " is 20 %."), whole, cancelled)).toEqual([
      "Completed",
      "| The tax is 20 %.",
      "Cancelled: by request",
    ]);
    // What streamed was a remark beside the work.
    expect(render(said(1, "I’ll look."), said(2, "I’ll look.", { note: true }), cancelled)).toEqual(
      ["I’ll look.", "Cancelled: by request"],
    );
    // Another process took over and began the answer again.
    const status = ev(2, "task.status", { status: "running", messageId: "answer-1" });
    expect(render(said(1, "The t"), status, said(3, "The tax"), cancelled)).toEqual([
      "status: running",
      "| The tax",
      "Cancelled: by request",
    ]);
  });
});

describe("renderEvent", () => {
  it("leaves out an event that only a newer service knows", () => {
    const newer = "agent.mood" as EventDto["type"];
    expect(renderEvent(ev(1, newer, { mood: "calm" }), ctx)).toEqual([]);
  });

  it("shows a repository choice and resumption in the history of an old task", () => {
    const history = [
      ev(1, "input.requested", { question: "Which repo did you mean?" }),
      ev(2, "input.answered", { answer: "PAY/ledger-api" }),
      ev(3, "task.status", { status: "running", phase: "resolve" }),
      ev(4, "repo.resolved", { tla: "PAY", repo: "ledger-api", slug: "acme/ledger-api" }),
    ];
    expect(history.flatMap((event) => renderEvent(event, ctx))).toEqual([
      "? Waiting for your input - Which repo did you mean?",
      "Answered: PAY/ledger-api",
      "status: running / resolve",
      "Repo: PAY/ledger-api",
    ]);
  });

  it("distinguishes a new push from a follow-up and offers a review link only when available", () => {
    const branch = "af/update";
    const url = "https://git.example.test/compare/af/update";
    expect(renderEvent(ev(1, "branch.pushed", { branch, url }))).toEqual([
      "Branch pushed: af/update",
      `   open a merge request: ${url}`,
    ]);
    expect(renderEvent(ev(2, "branch.pushed", { branch, updated: true }))).toEqual([
      "Branch updated: af/update",
    ]);
  });

  it("shows the plan that a turn ended with", () => {
    const plan = { title: "Reject empty emails", text: "1. Check the address" };
    const summary = "The plan is ready for you to review.";
    expect(renderEvent(ev(1, "task.completed", { summary, plan }), ctx)).toEqual([
      "Completed",
      "| # Reject empty emails",
      "|",
      "| 1. Check the address",
      "",
      "| The plan is ready for you to review.",
    ]);
    // One that this version cannot read leaves the answer.
    expect(renderEvent(ev(1, "task.completed", { summary, plan: { title: 1 } }), ctx)).toEqual([
      "Completed",
      "| The plan is ready for you to review.",
    ]);
  });

  it("renders steps", () => {
    expect(renderEvent(ev(1, "step.started", { step: "implement" }), ctx)).toEqual([
      "-> writing the change",
    ]);
    expect(
      renderEvent(ev(2, "step.finished", { step: "implement", ok: true, durationMs: 65_000 }), ctx),
    ).toEqual(["ok writing the change (1m05s)"]);
    expect(renderEvent(ev(3, "step.finished", { step: "verify", ok: false }), ctx)).toEqual([
      "!! running checks",
    ]);
  });

  it("collapses and truncates agent messages to one line", () => {
    const [line, ...rest] = renderEvent(
      ev(1, "agent.message", { role: "author", text: `hello\n\n${"word ".repeat(100)}` }),
      ctx,
    );
    expect(rest).toEqual([]);
    expect(line).not.toContain("\n");
    expect(line?.length).toBeLessThanOrEqual(80);
    expect(line?.startsWith("[author] hello word")).toBe(true);
    expect(line?.endsWith("…")).toBe(true);
  });

  it("shows log lines in full, wrapped to the terminal", () => {
    const checks = Array.from({ length: 6 }, (_, i) => `pnpm run check-${i}`).join(", ");
    const message = `Running checks on the base commit: ${checks}`;
    const lines = renderEvent(ev(1, "task.log", { message }), ctx);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(80);
    expect(lines.join(" ")).toBe(message);
    expect(lines.join("")).not.toContain("…");
  });

  it("keeps a log's own line breaks", () => {
    expect(
      renderEvent(
        ev(1, "task.log", { message: "Setup command failed: x\nline one\nline two" }),
        ctx,
      ),
    ).toEqual(["Setup command failed: x", "line one", "line two"]);
  });

  it("shows a long failure in full", () => {
    const error = `Unexpected error: ${"detail ".repeat(30).trim()}`;
    const [first = "", ...rest] = renderEvent(ev(1, "task.failed", { error }), ctx);
    expect(first.startsWith("Failed: Unexpected error:")).toBe(true);
    expect(rest.length).toBeGreaterThan(0);
    expect([first.slice("Failed: ".length), ...rest.map((l) => l.trim())].join(" ")).toBe(error);
  });

  it("renders tool calls compactly", () => {
    expect(renderEvent(ev(1, "agent.tool", { tool: "bash", command: "pnpm test" }), ctx)).toEqual([
      "   bash pnpm test",
    ]);
    const search = { tool: "search_code", summary: "Search code", detail: { query: "webhook" } };
    expect(renderEvent(ev(1, "agent.tool", search), ctx)).toEqual([
      "   search_code Search code “webhook”",
    ]);
  });

  it("lists the steps once, then where the agent is", () => {
    const steps = ["Find the bug", "Fix it"];
    const lines = (done: number) => renderEvent(ev(1, "agent.checklist", { steps, done }), ctx);
    expect(lines(0)).toEqual(["   1. Find the bug", "   2. Fix it"]);
    expect(lines(1)).toEqual(["   1/2 Fix it"]);
    expect(lines(2)).toEqual(["   2/2 All steps done"]);
  });

  it.each([
    [{ timedOut: true, exitCode: 124 }, "timed out"],
    [{ isError: true }, "error"],
    [{ durationMs: 12 }, "ok in 12ms"],
  ] as const)("explains a tool result without a usable exit code (%s)", (result, status) => {
    const event = ev(1, "agent.tool", { phase: "finished", ...result });
    expect(renderEvent(event)[0]?.trim()).toBe(`-> ${status}`);
  });

  it("renders how a tool call ended, and its output when verbose", () => {
    const result = ev(1, "agent.tool", {
      tool: "bash",
      phase: "finished",
      summary: "-> exit 1 in 56s",
      durationMs: 56_400,
      isError: true,
      exitCode: 1,
      timedOut: false,
      outputTail: "exit code: 1\n\nstdout:\n FAIL web/a.spec.ts\n Tests  1 failed\n",
    });
    expect(renderEvent(result, ctx)).toEqual(["      -> exit 1 in 56.4s"]);
    expect(renderEvent(result, { ...ctx, verbose: true })).toEqual([
      "      -> exit 1 in 56.4s",
      "         exit code: 1",
      "         ",
      "         stdout:",
      "          FAIL web/a.spec.ts",
      "          Tests  1 failed",
    ]);
  });

  it.each(["agent.context", "changes", "sandbox.stats"])(
    "leaves %s, which only feeds a live indicator, out of the transcript",
    (kind) => {
      expect(renderEvent(ev(1, "task.log", { kind, message: "The change is now…" }))).toEqual([]);
    },
  );

  it("renders check results, flagging failures that also fail on base", () => {
    const lines = renderEvent(
      ev(1, "verify.result", {
        checks: [
          { command: "pnpm lint", passed: true },
          { command: "pnpm test", passed: false, failedOnBase: true },
        ],
      }),
      ctx,
    );
    expect(lines).toEqual(["PASS pnpm lint", "FAIL pnpm test (also fails on the base commit)"]);
  });

  it("lists review findings by severity, most severe first", () => {
    const lines = renderEvent(
      ev(1, "review.round", {
        round: 2,
        verdict: "request_changes",
        summary: "Two problems.",
        findings: [
          { id: "R2-F1", severity: "nit", title: "naming" },
          { id: "R2-F2", severity: "blocker", title: "race", file: "a.ts", line: 9 },
          { id: "R2-F3", severity: "major", title: "leak" },
        ],
      }),
      ctx,
    );
    expect(lines[0]).toBe("Review round 2 request_changes");
    expect(lines.slice(2)).toEqual([
      "   [blocker] R2-F2 race (a.ts:9)",
      "   [major] R2-F3 leak",
      "   [nit] R2-F1 naming",
    ]);
  });

  it("renders PR and terminal events", () => {
    expect(renderEvent(ev(1, "pr.opened", { url: "https://x/pr/7", number: 7 }), ctx)).toEqual([
      "PR opened #7: https://x/pr/7",
    ]);
    expect(renderEvent(ev(2, "task.failed", { error: "sandbox died" }), ctx)).toEqual([
      "Failed: sandbox died",
    ]);
    expect(renderEvent(ev(3, "task.cancelled"), ctx)).toEqual(["Cancelled"]);
  });

  it("degrades gracefully on unexpected payloads", () => {
    expect(renderEvent(ev(1, "agent.message", { weird: 1 }), ctx)[0]).toContain('{"weird":1}');
    expect(renderEvent(ev(2, "review.round", {}), ctx)).toEqual(["Review round ?"]);
  });

  it("keeps known findings ahead of incomplete ones in advisory reviews", () => {
    const event = ev(1, "review.round", {
      verdict: "approve",
      advisory: true,
      findings: [null, { file: "a.ts" }, { severity: "nit", title: "Typo" }],
    });
    expect(renderEvent(event)).toEqual([
      "Review round ? approve (advisory)",
      "   [nit] Typo",
      "   [?] (untitled) (a.ts)",
    ]);
  });

  it("preserves useful partial updates when replaying older event payloads", () => {
    expect(renderEvent(ev(1, "verify.result", { command: "tests", passed: false }))).toEqual([
      "FAIL tests",
    ]);
    expect(renderEvent(ev(2, "step.finished", { name: "lint", outcome: "failed" }))).toEqual([
      "!! lint (failed)",
    ]);
    expect(renderEvent(ev(3, "task.failed"))).toEqual(["Failed"]);
    expect(renderEvent(ev(4, "task.cancelled", { reason: "by user" }))).toEqual([
      "Cancelled: by user",
    ]);
  });

  it("prefixes a timestamp when asked", () => {
    const [line] = renderEvent(ev(1, "task.created"), { ...ctx, time: true });
    expect(line).toMatch(/^\d\d:\d\d:\d\d Task created$/);
  });
});

describe("a chat's events", () => {
  const sha = "a".repeat(40);
  const uuid = "11111111-1111-4111-8111-111111111111";
  const turn = { messageId: "answer-1" };
  const command = { command: "pnpm test", cwd: ".", timeoutSeconds: 60 };
  const revision = { provider: "github", ref: "main", sha };
  const run = (payload: Record<string, unknown>, seq = 1) =>
    ev(seq, "execution", {
      ...turn,
      executionId: uuid,
      turn: 1,
      toolCallId: "call-1",
      revision,
      ...payload,
    });
  const result = { exitCode: 0, durationMs: 1200, stdout: "", stderr: "", truncated: false };
  const ended = (more: Record<string, unknown>) =>
    run({ phase: "completed", result: { ...result, warm: false, timing: {}, ...more } });
  const edit = (payload: Record<string, unknown>) =>
    ev(1, "draft", { ...turn, turn: 1, revision: uuid, ...payload });
  const publication = (payload: Record<string, unknown>) =>
    ev(1, "publication", {
      id: uuid,
      actor: "ada",
      revision: uuid,
      branch: "af/retry",
      target: "main",
      repository: "acme/ledger",
      pushed: true,
      ...payload,
    });

  it("shows notes whole, and leaves the answer to the end of the turn", () => {
    const text = "I’ll read the client, then add the retry and a test for it.";
    const author = { ...turn, role: "author" };
    expect(renderEvent(ev(1, "agent.message", { ...author, text, note: true }), ctx)).toEqual([
      text,
    ]);
    expect(renderEvent(ev(2, "agent.message", { ...author, text: "The re" }), ctx)).toEqual([]);
    expect(renderEvent(ev(3, "repo.resolved", { ...turn, revision }), ctx)).toEqual([]);
    const branch = { repository: "ledger", from: "main", to: "feature/one" };
    expect(renderEvent(ev(4, "branch.switched", branch), ctx)).toEqual([
      "Branch: feature/one in ledger",
    ]);
  });

  it("shows a command as one line and says how it ended", () => {
    expect(renderEvent(run({ phase: "requested", operation: command, requestedMs: 0 }))).toEqual([
      "   $ pnpm test",
    ]);
    const nested = { ...command, cwd: "apps/web" };
    expect(renderEvent(run({ phase: "requested", operation: nested, requestedMs: 0 }))).toEqual([
      "   apps/web $ pnpm test",
    ]);
    expect(renderEvent(run({ phase: "running", actualSha: sha }))).toEqual([]);
    expect(renderEvent(ended({}))).toEqual(["      -> exit 0 in 1.2s"]);
    expect(renderEvent(ended({ failure: "timeout" }))).toEqual(["      -> timed out"]);
    expect(renderEvent(ended({ failure: "infrastructure", boxFailure: "busy" }))).toEqual([
      "      -> Every box is in use. The command did not run.",
    ]);
  });

  it("marks a failed command and adds the end of its output when verbose", () => {
    const failed = ended({ exitCode: 1, stdout: "1 failed\n", stderr: "AssertionError" });
    expect(renderEvent(failed, { ...ctx, style: colorStyle })).toEqual([
      colorStyle.red("      -> exit 1 in 1.2s"),
    ]);
    expect(renderEvent(failed, { ...ctx, verbose: true })).toEqual([
      "      -> exit 1 in 1.2s",
      "         1 failed",
      "         ",
      "         AssertionError",
    ]);
  });

  it("names the files of an edit once, and what became of the draft", () => {
    const files = [{ path: "src/client.ts", action: "update" }];
    const request = { ...command, command: "Edit files" };
    expect(
      renderEvent(
        run({ phase: "requested", operation: request, requestedMs: 0, draftRevision: uuid }),
      ),
    ).toEqual([]);
    expect(renderEvent(edit({ phase: "requested", files }))).toEqual(["   update src/client.ts"]);
    expect(renderEvent(edit({ phase: "capturing" }))).toEqual([]);
    expect(renderEvent(edit({ phase: "saved" }))).toEqual(["Draft saved"]);
    expect(renderEvent(edit({ phase: "conflict" }))[0]).toContain("branch changed");
  });

  it("gives the link once a request is published", () => {
    const link = { number: 7, url: "https://git.example.test/pull/7" };
    expect(renderEvent(publication({ phase: "creating" }))).toEqual([]);
    expect(renderEvent(publication({ phase: "pushing" }))).toEqual(["Pushing af/retry"]);
    expect(renderEvent(publication({ phase: "published", link }))).toEqual([
      "Published #7: https://git.example.test/pull/7",
    ]);
    expect(renderEvent(publication({ phase: "blocked" }))).toEqual(["Publication blocked"]);
    expect(renderEvent(publication({ phase: "published" }))).toEqual(["Published af/retry"]);
  });
});

describe("tasks", () => {
  const now = new Date("2026-01-01T12:10:00.000Z");

  it("formats ages", () => {
    expect(formatAge("not a date", now)).toBe("?");
    expect(formatAge("2026-01-01T12:11:00.000Z", now)).toBe("0s");
    expect(formatAge("2026-01-01T12:09:30.000Z", now)).toBe("30s");
    expect(formatAge("2026-01-01T11:00:00.000Z", now)).toBe("1h");
    expect(formatAge("2025-12-28T12:10:00.000Z", now)).toBe("4d");
  });

  it("preserves full ids and partial targets in task listings", () => {
    const tasks = [
      makeTask({ status: "queued", repo: null, tla: null }),
      makeTask({ status: "cancelled", repo: null }),
      makeTask({ status: "failed", tla: null }),
      makeTask({ status: "completed" }),
    ];
    const lines = renderTaskList(tasks, { ...ctx, idLength: 36 }, now);
    expect(lines.map((line) => line.split(/\s+/).slice(0, 4))).toEqual([
      [tasks[0]!.id, "queued", "-", "10m"],
      [tasks[1]!.id, "cancelled", "PAY", "10m"],
      [tasks[2]!.id, "failed", "ledger-api", "10m"],
      [tasks[3]!.id, "completed", "PAY/ledger-api", "10m"],
    ]);
  });

  it("shows the commit and review URL in both task detail and the final outcome", () => {
    const task = makeTask({
      status: "completed",
      result: {
        kind: "branch",
        branch: "af/update",
        commit: "1234567890abcdef",
        url: "https://git.example.test/compare/af/update",
      },
    });
    const branch = [
      "branch:   af/update @ 1234567890ab",
      "          open a merge request: https://git.example.test/compare/af/update",
    ];
    expect(renderOutcome(task)).toEqual(["Task completed.", ...branch]);
    expect(renderTaskDetail(task).slice(-2)).toEqual(branch);
  });

  it("reports why a task ended without a push", () => {
    const patch = makeTask({
      status: "completed",
      result: { kind: "patch", reason: "read-only" },
    });
    expect(renderOutcome(patch)).toContain("result:   patch only (read-only)");
    const unchanged = makeTask({
      status: "completed",
      result: { kind: "no_changes", reason: "already fixed" },
    });
    expect(renderOutcome(unchanged)).toContain("result:   no changes (already fixed)");
    const failed = makeTask({ status: "failed", error: "lease lost" });
    expect(renderOutcome(failed)).toEqual(["Task failed.", "error:    lease lost"]);
    expect(renderTaskDetail(failed)).toContain("error:    lease lost");
    expect(renderOutcome(makeTask({ status: "cancelled" }))).toEqual(["Task cancelled."]);
  });

  it("lists tasks with a short id", () => {
    const [line] = renderTaskList([makeTask()], ctx, now);
    expect(line).toMatch(/^aaaaaaaa {2}running {2}PAY\/ledger-api {2}10m {2}Add retry/);
    expect(renderTaskList([], ctx)).toEqual(["No tasks."]);
  });

  it("shows the request that an old task opened", () => {
    const result = { url: "https://x/pr/1", number: 1, branch: "af/x", draft: false } as const;
    const lines = renderTaskDetail(makeTask({ result: { kind: "pull_request", ...result } }));
    expect(lines).toContain("PR:       https://x/pr/1 [af/x]");
  });

  it("renders follow-up messages, PR updates and the agent's summary", () => {
    expect(renderEvent(ev(1, "user.message", { text: "line one\nline two" }), ctx)).toEqual([
      "You: line one",
      "     line two",
    ]);
    expect(renderEvent(ev(1, "user.message", { text: "", fileCount: 2 }), ctx)).toEqual([
      "You: 2 files",
    ]);
    expect(renderEvent(ev(1, "draft.confirmed", { text: "Save the skill." }), ctx)).toEqual([
      "You: Save the skill.",
    ]);
    expect(
      renderEvent(
        ev(2, "pr.updated", { url: "https://x/pr/7", number: 7, branch: "b", commit: "c" }),
        ctx,
      ),
    ).toEqual(["PR updated #7: https://x/pr/7"]);
    const long = "word ".repeat(60).trim();
    expect(renderEvent(ev(3, "task.completed", { summary: `Done.\n${long}` }), ctx)).toEqual([
      "Completed",
      "| Done.",
      `| ${long}`,
    ]);
    expect(renderEvent(ev(4, "task.completed", {}), ctx)).toEqual(["Completed"]);
  });

  it("shows the turn count only for conversations", () => {
    const one = renderTaskDetail(makeTask(), ctx, now).join("\n");
    expect(one).not.toContain("turns:");
    const many = renderTaskDetail(makeTask({ turns: 3 }), ctx, now).join("\n");
    expect(many).toContain("turns:    3");
    expect(renderTaskList([makeTask({ turns: 3 })], ctx, now)[0]).toContain("(3 turns)");
    expect(renderTaskList([makeTask()], ctx, now)[0]).not.toContain("turns");
  });

  it("truncates safely", () => {
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("abc", 4)).toBe("abc");
  });
});

describe("renderCatalog", () => {
  it("distinguishes no access from an empty team and includes usable aliases", () => {
    expect(renderCatalog({ tlas: [] })).toEqual(["No repositories available to you."]);
    const lines = renderCatalog({
      tlas: [
        { key: "OPS", name: "Operations", description: "", repos: [] },
        {
          key: "PAY",
          name: "Payments",
          description: "Team\nA",
          repos: [
            { name: "api", slug: "org/api", aliases: ["v1", "v2"], description: "Billing" },
            { name: "ui", slug: "org/ui", aliases: [], description: "" },
          ],
        },
      ],
    });
    expect(lines).toEqual([
      "OPS  Operations",
      "  (no repos)",
      "",
      "PAY  Payments - Team A",
      "  api (aka v1, v2) - Billing",
      "  ui",
    ]);
  });
});
