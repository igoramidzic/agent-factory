import { describe, it, expect } from "vitest";
import { runAgent, authorTools, loadEnv, reviewerTools, submitWork, submitReview } from "@af/core";
import { ScriptedModel } from "@af/core/testing";
import { createDockerSandboxProvider } from "@af/sandbox-docker";
import { createProcessSandboxProvider } from "@af/sandbox-process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandboxProvider } from "../src/providers";

describe("factory Pi execution", () => {
  it("rejects credential forwarding", () => {
    const env = loadEnv({
      AF_SANDBOX_ENV: "GOOGLE_APPLICATION_CREDENTIALS",
    });
    expect(() =>
      createSandboxProvider(env, { GOOGLE_APPLICATION_CREDENTIALS: "/private/secret" }),
    ).toThrow(/GOOGLE_APPLICATION_CREDENTIALS/);
  });
  it("rejects credential mounts without blocking trusted certificates", () => {
    for (const overrides of [
      { AF_SANDBOX_FILES: "~/.config/gcloud/application_default_credentials.json:/tmp/key" },
      { AF_SANDBOX_FILES: "~/.config/gcloud:/tmp/auth" },
      { AF_SANDBOX_VOLUMES: "agent-home:/root/.gemini" },
      { AF_SANDBOX_VOLUMES: "agent-home:/home/user/.pi" },
    ]) {
      expect(() => createSandboxProvider(loadEnv(overrides))).toThrow(/credential mounts/);
    }
    expect(() =>
      createSandboxProvider(loadEnv({ AF_SANDBOX_FILES: "ca.crt:/tmp/ca.crt" })),
    ).not.toThrow();
  });
  it.each(["process", ...(process.env.AF_TEST_SANDBOX_RUNTIME ? ["container"] : [])])(
    "uses only factory tools in the %s sandbox",
    async (kind) => {
      const root = await mkdtemp(join(tmpdir(), "af-pi-test-"));
      const provider =
        kind === "process"
          ? createProcessSandboxProvider({ root })
          : createDockerSandboxProvider({
              runtime: process.env.AF_TEST_SANDBOX_RUNTIME,
              factoryId: randomUUID(),
              image: process.env.AF_TEST_SANDBOX_IMAGE ?? "docker.io/library/node:24-bookworm",
              network: "none",
            });
      const box = await provider.create({});
      try {
        const model = new ScriptedModel((role) =>
          role === "author"
            ? [
                [
                  { tool: "write_file", input: { path: "example", content: "before" } },
                  {
                    tool: "edit_file",
                    input: {
                      path: "example",
                      old_text: "before",
                      new_text: "after",
                      replace_all: false,
                    },
                  },
                ],
                [{ tool: "bash", input: { command: "pwd && cat example", timeout_seconds: null } }],
                [
                  {
                    tool: "submit_work",
                    input: {
                      title: "fix example",
                      summary: "edited",
                      testing: "read",
                      responses: [],
                    },
                  },
                ],
              ]
            : [
                [
                  { tool: "bash", input: { command: "echo bad > example", timeout_seconds: null } },
                  { tool: "write", input: { path: "example", content: "bad" } },
                  { tool: "write_file", input: { path: "example", content: "bad" } },
                ],
                [
                  {
                    tool: "read_file",
                    input: { path: "example", start_line: null, max_lines: null },
                  },
                ],
                [
                  {
                    tool: "submit_review",
                    input: { verdict: "approve", summary: "ok", findings: [], prior_findings: [] },
                  },
                ],
              ],
        );
        const base = {
          system: "factory policy",
          prompt: "synthetic",
          model: model.languageModel("approved"),
          maxTurns: 6,
        };
        const author = await runAgent({
          ...base,
          role: "author",
          tools: authorTools(box),
          finish: submitWork,
        });
        expect(author.result.title).toBe("fix example");
        expect(JSON.stringify(model.requests[2]?.messages.at(-1))).toContain(box.workdir);
        const review = await runAgent({
          ...base,
          role: "reviewer",
          tools: reviewerTools(box),
          finish: submitReview,
        });
        expect(review.result.verdict).toBe("approve");
        expect(model.requests[3]?.messages).toHaveLength(1);
        expect(model.requests[3]?.tools.map((t) => t.name)).toEqual(["read_file", "submit_review"]);
        expect(JSON.stringify(model.requests[5]?.messages.at(-1))).toContain("after");
        expect(new TextDecoder().decode(await box.readFile("example"))).toBe("after");
      } finally {
        await box.destroy();
        await rm(root, { recursive: true, force: true });
      }
    },
    30000,
  );
});
