import { expect, it } from "vitest";
import type { RepositoryToolActivity } from "../src";
import { reported, type ReportedOutput } from "../src/agent/activity";

const call = { tool: "write_document" as const, toolCallId: "", summary: "Write plan.md" };

/** Runs one call and gives what the model reads, and what the app shows of how it ended. */
async function run(work: () => Promise<ReportedOutput>) {
  const shown: RepositoryToolActivity[] = [];
  const told = await reported((event) => void shown.push(event), call, work, "Could not save.");
  expect(shown[0]).toEqual({ ...call, toolCallId: "write_document", phase: "started" });
  expect(shown).toHaveLength(2);
  return { told, ended: shown[1]! };
}

it("shows what a call did, and gives the model only its answer", async () => {
  const document = { id: crypto.randomUUID(), name: "plan.md", title: "Plan", version: 1 };
  const { told, ended } = await run(async () => ({ content: "Saved.", document }));
  expect(told).toEqual({ content: "Saved." });
  expect(ended).toMatchObject({ phase: "finished", isError: false, document });
  expect(ended).not.toHaveProperty("error");
});

it("shows the first sentence of a refusal, and gives the model all of it", async () => {
  const content = "That name is taken. Choose another, or edit the document.";
  const { told, ended } = await run(async () => ({ content, isError: true }));
  expect(told).toEqual({ content, isError: true });
  expect(ended).toMatchObject({ phase: "finished", isError: true, error: "That name is taken" });
});

it("keeps what went wrong inside to itself", async () => {
  const { told, ended } = await run(() => Promise.reject(new Error("db.internal:5432 refused")));
  expect(told).toEqual({ content: "Could not save.", isError: true });
  expect(JSON.stringify(ended)).not.toContain("5432");
});
