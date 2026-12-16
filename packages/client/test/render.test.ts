import { describe, expect, it } from "vitest";
import {
  defaultContext,
  formatAge,
  renderEvent,
  renderQuestion,
  renderTaskDetail,
  renderTaskList,
  truncate,
} from "../src/render";
import { ev, escalation, makeTask, repoQuestion } from "./fixtures";

const ctx = { ...defaultContext, width: 80 };

describe("renderEvent", () => {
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

  it("renders a live sandbox sample on one line", () => {
    const sample = ev(1, "task.log", {
      kind: "sandbox.stats",
      message: "Sandbox: ...",
      command: "pnpm exec vitest run",
      runningMs: 47_000,
      cpus: 4,
      cpuPercent: 26,
      load1: 1.1,
      memUsedMb: 3072,
      memTotalMb: 8192,
      oomKills: 0,
      top: [{ rssMb: 2048, command: "node   vitest" }],
    });
    expect(renderEvent(sample, { ...ctx, width: 120 })).toEqual([
      "      sandbox: 47.0s | cpu 26% of 4 | mem 3.0/8.0 GB | 2.0 GB node vitest",
    ]);
    // Narrow terminals lose the end of the process name, not its size.
    expect(renderEvent(sample, ctx)[0]).toMatch(/\| 2\.0 GB node …$/);
    expect(renderEvent(ev(2, "task.log", { ...sample.payload, oomKills: 2 }), ctx)[0]).toContain(
      "OOM kills 2",
    );
  });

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

  it("prefixes a timestamp when asked", () => {
    const [line] = renderEvent(ev(1, "task.created"), { ...ctx, time: true });
    expect(line).toMatch(/^\d\d:\d\d:\d\d Task created$/);
  });
});

describe("tasks", () => {
  const now = new Date("2026-01-01T12:10:00.000Z");

  it("formats ages", () => {
    expect(formatAge("2026-01-01T12:09:30.000Z", now)).toBe("30s");
    expect(formatAge("2026-01-01T11:00:00.000Z", now)).toBe("1h");
    expect(formatAge("2025-12-28T12:10:00.000Z", now)).toBe("4d");
  });

  it("lists tasks with short id, flagging those awaiting input", () => {
    const lines = renderTaskList(
      [
        makeTask(),
        makeTask({ id: "bbbbbbbb-2222-4222-8222-222222222222", status: "awaiting_input" }),
      ],
      ctx,
      now,
    );
    expect(lines[0]).toMatch(
      /^aaaaaaaa {2}running {2}implement {2}PAY\/ledger-api {2}10m {2}Add retry/,
    );
    expect(lines[1]).toContain("INPUT");
    expect(renderTaskList([], ctx)).toEqual(["No tasks."]);
  });

  it("shows the pending question and PR link in status", () => {
    const lines = renderTaskDetail(
      makeTask({
        status: "awaiting_input",
        pendingInput: repoQuestion,
        result: {
          kind: "pull_request",
          url: "https://x/pr/1",
          number: 1,
          branch: "af/x",
          draft: false,
          reviewerRequested: null,
        },
      }),
      ctx,
      { now, replyHint: (_input, id) => `af reply ${id.slice(0, 8)} 1` },
    ).join("\n");
    expect(lines).toContain("PR:       https://x/pr/1");
    expect(lines).toContain("1) PAY/ledger-api [PAY/ledger-api]");
    expect(lines).toContain("2) PAY/billing [PAY/billing] - Invoices");
    expect(lines).toContain("af reply aaaaaaaa 1");
  });

  it("numbers escalation options and mentions --fix/--accept", () => {
    const text = renderQuestion(escalation, ctx, "use --fix").join("\n");
    expect(text).toContain("3) Abandon [abandon]");
    expect(text).toContain("use --fix");
  });

  it("renders follow-up messages, PR updates and the agent's summary", () => {
    expect(renderEvent(ev(1, "user.message", { text: "line one\nline two" }), ctx)).toEqual([
      "You: line one",
      "     line two",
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
    const one = renderTaskDetail(makeTask(), ctx, { now }).join("\n");
    expect(one).not.toContain("turns:");
    const many = renderTaskDetail(makeTask({ turns: 3 }), ctx, { now }).join("\n");
    expect(many).toContain("turns:    3");
    expect(renderTaskList([makeTask({ turns: 3 })], ctx, now)[0]).toContain("(3 turns)");
    expect(renderTaskList([makeTask()], ctx, now)[0]).not.toContain("turns");
  });

  it("truncates safely", () => {
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("abc", 4)).toBe("abc");
  });
});
