// Standalone local stack. Never use the normal queue, agent credentials or remotes.
import { resolve } from "node:path";
import { buildApp } from "@af/api";
import { createLocalAuth } from "@af/api/auth";
import { createWebApp } from "@af/api/web";
import { createClient } from "@af/client";
import { runTask, type OpenPullRequestInput } from "@af/core";
import {
  createGitFixture,
  FakeScm,
  ScriptedModel,
  LocalSandboxProvider,
  readFromFixture,
} from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { Worker } from "../src/worker";
import { decisionScript, file, prompt } from "./decision-model";

process.env.TEST_DATABASE_URL = "postgres://af:af@localhost:5432/agent_factory";
const { createTestDatabase } = await import("@af/db/testing");
const db = await createTestDatabase();
const { store } = db;
const slug = "demo/checkout";
const fixture = await createGitFixture({
  "README.md": "Sale ad: Free shipping over $50.\nCheckout: Free shipping on $50 or more.\n",
  "shipping.test.js": `const assert = require("node:assert/strict");
const { freeShipping } = require("./shipping");
assert.equal(freeShipping(4999), false);
assert.equal(freeShipping(5001), true);
`,
  ".agent-factory.yml": "verify:\n  - node shipping.test.js\n",
});
const app = await buildApp({
  store,
  auth: createLocalAuth(store, { email: "demo@example.test", displayName: "Local demo" }),
  web: createWebApp(resolve(import.meta.dirname, "../../web/dist")),
});
let baseUrl: string;
class DemoScm extends FakeScm {
  override async openPullRequest(repo: string, input: OpenPullRequestInput) {
    const pr = await super.openPullRequest(repo, input);
    return { ...pr, url: baseUrl + "/pull/" + pr.number };
  }
}
const scm = new DemoScm({ [slug]: fixture });
app.get("/pull/:number", async (request, reply) => {
  const pr = scm.pullRequests.find(
    (p) => p.number === Number((request.params as { number: string }).number),
  );
  if (!pr) return reply.code(404).send("Unknown demo PR");
  const code = await readFromFixture(fixture, pr.input.head, file);
  return reply
    .type("text/plain; charset=utf-8")
    .send(["Local demo PR #" + pr.number, pr.input.title, file, code, pr.input.body].join("\n\n"));
});

const worker = new Worker({
  store,
  workerId: "decision-demo",
  concurrency: 1,
  leaseMs: 30000,
  maxAttempts: 3,
  log: console,
  async run(taskId, signal) {
    const answer = (await store.latestAnswer(taskId, "escalation"))?.answer;
    const fixed = answer?.decisions?.filter((d) => d.decision === "fix").map((d) => d.findingId);
    const model = new ScriptedModel((agent, run) =>
      decisionScript(agent, answer ? run + 2 : run, fixed),
    );
    return runTask(
      {
        store,
        scm,
        sandboxes: new LocalSandboxProvider(),
        models: model,
        config: {
          authorModel: "demo-author",
          reviewerModel: "demo-reviewer",
          effort: "low",
          maxReviewRounds: 3,
          maxCheckFixAttempts: 2,
          authorMaxTurns: 10,
          reviewerMaxTurns: 10,
          verifyTimeoutMs: 30000,
          baseline: "lazy",
          parallelChecks: false,
          branchPrefix: "demo/",
          sandboxImage: "unused",
        },
      },
      taskId,
      { signal },
    );
  },
});
try {
  await syncCatalog(
    db.pool,
    {
      version: 1,
      defaults: { scmProvider: "gitlab" },
      users: [],
      tlas: [
        {
          key: "DEM",
          name: "Local demo",
          description: "",
          submission: "members",
          members: [],
          repos: [
            {
              name: "checkout",
              slug,
              description: "Scripted free shipping decision",
              aliases: [],
              readOnly: false,
            },
          ],
        },
      ],
    },
    { scmProvider: "gitlab" },
  );
  baseUrl = await app.listen({ host: "127.0.0.1", port: Number(process.env.DEMO_PORT ?? 5184) });
  await worker.start();
  const client = createClient({ baseUrl });
  const task = await client.createTask({ repo: "DEM/checkout", prompt });
  process.stdout.write(baseUrl + "/tasks/" + task.id + "\n");
  await new Promise<void>((done) => {
    process.once("SIGINT", () => done());
    process.once("SIGTERM", () => done());
  });
} finally {
  await worker.stop();
  await app.close();
  await fixture.cleanup();
  await db.cleanup();
}
