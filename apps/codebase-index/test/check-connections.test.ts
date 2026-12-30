/** `scripts/check-connections.mjs`, which measures whether a deployment records who calls whom. */

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";

const script = fileURLToPath(new URL("../../../scripts/check-connections.mjs", import.meta.url));

/** Answers with what the test wrote for the project, and notes how it was asked. */
const gcloud = `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(__dirname + "/asked", args.join(" ") + "\\n");
const project = args.find((arg) => arg.startsWith("--project=")).slice(10);
const known = JSON.parse(readFileSync(__dirname + "/known.json", "utf8"))[project];
if (!known) {
  console.error("ERROR: You do not have permission to access " + project);
  process.exit(1);
}
console.log(JSON.stringify(args[0] === "run" ? known.services : known.requests));
`;

type Env = Record<string, string | undefined>;

const addressOf = (name: string) => `https://${name}-x1-ue.a.run.app`;

function service(name: string, env: Env = {}, account = name, urls = [addressOf(name)]) {
  return {
    metadata: { name, annotations: { "run.googleapis.com/urls": JSON.stringify(urls) } },
    spec: {
      template: {
        spec: {
          serviceAccountName: `${account}@example.com`,
          containers: [
            {
              env: Object.entries(env).map(([name, value]) =>
                value === undefined
                  ? { name, valueFrom: { secretKeyRef: { name: "secret", key: "latest" } } }
                  : { name, value },
              ),
            },
          ],
        },
      },
    },
    status: { url: urls[0], address: { url: urls[0] } },
  };
}

/** A request that came after so many milliseconds and took so many. */
const request = (name: string, trace: string, ip: string, after: number, took: number) => ({
  timestamp: new Date(Date.UTC(2026, 0, 1) + after).toISOString(),
  ...(trace && { trace: `projects/shop/traces/${trace}` }),
  httpRequest: { latency: `${took / 1000}s`, remoteIp: ip },
  resource: { labels: { service_name: name } },
});

function check(known: Record<string, { services: object[]; requests: object[] }>, args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "af-connections-"));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  writeFileSync(join(dir, "gcloud"), gcloud);
  chmodSync(join(dir, "gcloud"), 0o755);
  writeFileSync(join(dir, "known.json"), JSON.stringify(known));
  const out = join(dir, "connections.csv");
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args, "--out", out], {
    env: { PATH: `${dir}:${process.env.PATH}` },
    encoding: "utf8",
  });
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  return { status, stdout, stderr, table: read(out), asked: read(join(dir, "asked")) };
}

const USER = "203.0.113.7";
const EGRESS = "10.8.0.4";

it("finds the services whose own address is in the settings of another one", () => {
  const { status, stdout, table } = check(
    {
      shop: {
        services: [
          service("web", {
            OWN_URL: addressOf("web"),
            API: `{"orders":"https://user:hunter2@orders-x1-ue.a.run.app/v1"}`,
            PAYMENTS_HOST: "payments-2.example.run.app",
            STORAGE: "https://storage.googleapis.com/bucket",
            PARTNER: "https://api.partner.example/v2?key=hunter3",
            LEDGER_URL: undefined,
          }),
          service("orders", {}, "shared"),
        ],
        requests: [],
      },
      bank: {
        services: [
          service("payments", {}, "shared", [
            addressOf("payments"),
            "https://payments-2.example.run.app",
          ]),
        ],
        requests: [],
      },
    },
    ["--project", "shop", "--project", "bank"],
  );
  expect(status).toBe(0);
  expect(table.split("\n")).toEqual([
    "caller,called,settings,requests",
    "shop/web,bank/payments,PAYMENTS_HOST,0",
    "shop/web,shop/orders,API,0",
    "shop/web,api.partner.example,PARTNER,",
    "",
  ]);
  expect(stdout).toContain("with an account that no other one has: 1 of 3 (33%)");
  expect(stdout).toContain("Settings: 2 connections");
  expect(stdout).toContain("addresses that no listed service has: 1");
  expect(stdout).toContain("settings from secrets, which were not read: 1");
  // The settings may hold credentials, and the summary is shown to others.
  expect(stdout + table).not.toMatch(/hunter/);
  expect(stdout).not.toMatch(/orders|payments|shop/);
});

it("takes a request for a call only when one service can have made it", () => {
  const { stdout, table } = check(
    {
      shop: {
        services: [
          service("web", { ORDERS: addressOf("orders"), STOCK: addressOf("stock") }),
          service("orders"),
          service("stock"),
        ],
        requests: [
          // The newest come first, as in the log.
          request("orders", "called", EGRESS, 20, 50),
          request("web", "called", USER, 0, 100),
          // The browser of one person calls both at once.
          request("stock", "browser", USER, 20, 50),
          request("web", "browser", USER, 0, 100),
          // Web or orders may have called stock here.
          request("stock", "chain", EGRESS, 30, 10),
          request("orders", "chain", "10.8.0.5", 20, 50),
          request("web", "chain", USER, 0, 100),
          // Web was done before.
          request("stock", "later", EGRESS, 200, 10),
          request("web", "later", USER, 0, 100),
          // At the same time, for somebody else.
          request("stock", "other", EGRESS, 20, 10),
          request("stock", "", EGRESS, 20, 10),
        ],
      },
    },
    ["--project", "shop"],
  );
  expect(table.split("\n").slice(1, -1)).toEqual([
    "shop/web,shop/orders,ORDERS,2",
    "shop/web,shop/stock,STOCK,0",
  ]);
  expect(stdout).toContain("Requests in 60 minutes: 11, to 3 services");
  expect(stdout).toContain("with a trace: 10 of 11 (91%)");
  expect(stdout).toContain("from a known service: 2 of 11 (18%), 1 connections");
  expect(stdout).toContain("from a service, but unclear which: 2 of 11 (18%)");
  expect(stdout).toContain("connections in the settings, both services in use: 2");
  expect(stdout).toContain("of these seen in the requests: 1 of 2 (50%)");
});

it("only reads, for the time it was given", () => {
  const { asked } = check({ shop: { services: [], requests: [] } }, [
    "--project",
    "shop",
    "--minutes",
    "30",
  ]);
  const [listed, logged, ...more] = asked.trim().split("\n");
  expect(listed).toBe("run services list --project=shop --format=json");
  expect(logged).toMatch(/^logging read log_id\("run\.googleapis\.com\/requests"\) AND /);
  const [from, to] = [...logged!.matchAll(/timestamp[>=<]+"([^"]+)"/g)].map(([, time]) =>
    Date.parse(time!),
  );
  expect(to! - from!).toBe(30 * 60_000);
  expect(more).toEqual([]);
});

it("says what stopped it, and writes nothing", () => {
  const refused = check({}, ["--project", "secret"]);
  expect(refused).toMatchObject({ status: 1, stdout: "", table: "" });
  expect(refused.stderr).toContain("You do not have permission to access secret");
  for (const args of [[], ["--project", "shop", "--minutes", "soon"]])
    expect(check({}, args)).toMatchObject({
      status: 1,
      stderr: expect.stringContaining("Usage:") as string,
      asked: "",
    });
});
