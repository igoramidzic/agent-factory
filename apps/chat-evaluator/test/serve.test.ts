import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasTestDatabase } from "@af/db/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { lacksOf } from "../src/lacks";
import type { EvaluatorInput } from "../src/run";
import { serve } from "../src/serve";
import { readSettings } from "../src/settings";
import { certificatesIn } from "../src/world/certificate";
import { passedOn } from "../src/world/processes";
import { addEvaluation, evaluatorDatabase } from "./database";

it.skipIf(!hasTestDatabase)(
  "stays, says that it is there, and takes what is started meanwhile",
  async (context) => {
    const database = await evaluatorDatabase(context);
    const { pool, store } = database;
    await pool.query('CREATE SCHEMA "chat_check_1700000000_0123abcd"');
    const stop = new AbortController();
    const input: EvaluatorInput = {
      store,
      db: pool,
      env: {},
      models: {
        languageModel: () => {
          throw new Error("No model");
        },
      },
      tests: [],
      pairs: [],
      lacks: new Set(),
      atOnce: 2,
      revision: null,
      code: "c1",
      log: vi.fn(),
      tickMs: 20,
    };
    const serving = serve(input, stop.signal, { tellMs: 20 });
    onTestFinished(async () => {
      stop.abort();
      await serving;
    });
    const seen = async () => {
      const { rows } = await pool.query<{ at_once: number; seen_at: Date }>(
        "SELECT at_once,seen_at FROM service",
      );
      return rows[0];
    };
    await expect.poll(async () => (await seen())?.at_once).toBe(2);
    const first = (await seen())!.seen_at.getTime();
    await expect.poll(async () => (await seen())!.seen_at.getTime()).toBeGreaterThan(first);
    // What a killed one left behind long ago is gone.
    const { rows } = await pool.query("SELECT FROM pg_namespace WHERE nspname LIKE 'chat_check_%'");
    expect(rows).toEqual([]);

    const id = await addEvaluation(database, ["gone"]);
    const { rows: ended } = await vi.waitFor(async () => {
      const found = await pool.query(
        `SELECT t.reason,e.code,e.revision FROM trials t JOIN evaluations e ON e.id=t.evaluation_id
         WHERE e.id=$1 AND t.status='failed'`,
        [id],
      );
      expect(found.rows).toHaveLength(1);
      return found;
    }, 10_000);
    expect(ended).toEqual([{ reason: "no_test", code: "c1", revision: null }]);

    stop.abort();
    await serving;
    await addEvaluation(database, ["later"]);
    expect(await store.open()).toBe(true);
  },
  30_000,
);

it("hands out a certificate until it is a day old", async () => {
  const directory = mkdtempSync(join(tmpdir(), "certificates-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const next = certificatesIn(directory);
  const first = await next();
  expect(await next()).toBe(first);
  const aged = certificatesIn(directory, { freshMs: 0 });
  const [old, fresh] = [await aged(), await aged()];
  expect(fresh.path).not.toBe(old.path);
  expect(fresh.cert.equals(old.cert)).toBe(false);
  // One that cannot be made is tried again.
  const nowhere = certificatesIn(join(directory, "none"));
  await expect(nowhere()).rejects.toThrow("ENOENT");
  await expect(nowhere()).rejects.toThrow("ENOENT");
});

it("passes on what commands get by name, and no other setting", () => {
  const env = passedOn({
    PATH: "/bin",
    AF_SANDBOX_ENV: "NPM_REGISTRY, MODE=fast\nHTTPS_PROXY",
    NPM_REGISTRY: "https://npm.example.com",
    MODE: "slow",
    HTTPS_PROXY: "http://proxy.example.com",
    GITLAB_TOKEN: "secret",
    AF_JIRA_CLIENT_SECRET: "secret",
  });
  expect(env).toMatchObject({
    NPM_REGISTRY: "https://npm.example.com",
    HTTPS_PROXY: "http://proxy.example.com",
  });
  expect(Object.values(env)).not.toContain("secret");
});

it("leaves out what the chats do not have here", () => {
  const lacks = (settings: Record<string, string>, env = {}) => [
    ...lacksOf(readSettings(settings), env),
  ];
  const boxes = { AF_SANDBOX_PROVIDER: "cloud-run" };
  expect(lacks(boxes)).toEqual([]);
  expect(lacks({ AF_SANDBOX_PROVIDER: "process" })).toEqual(["shell"]);
  expect(lacks({ ...boxes, AF_CHAT_WEB: "false" })).toEqual(["web"]);
  // Behind a proxy the chats have no web pages, unless they are told that they may.
  const proxied = { NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: "http://proxy.example.com" };
  expect(lacks(boxes, proxied)).toEqual(["web"]);
  expect(lacks({ ...boxes, AF_CHAT_WEB_PROXY: "true" }, proxied)).toEqual([]);
});
