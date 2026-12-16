import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AgentLabel } from "../src/components/agents";
import { summarize } from "../src/lib/activity";

it("labels the active agent and clears the label between agent steps", () => {
  const events = ["implement", "verify", "review"].map((step, seq) => ({
    seq,
    taskId: "t",
    createdAt: new Date(seq * 1000).toISOString(),
    type: "step.started" as const,
    payload: { step },
  }));
  const labels = events.map((_, i) => {
    const activity = summarize(events.slice(0, i + 1));
    return renderToStaticMarkup(<AgentLabel role={activity.agent} />);
  });
  expect(labels[0]).toContain("Coding agent");
  expect(labels[1]).toBe("");
  expect(labels[2]).toContain("Review agent");
});
