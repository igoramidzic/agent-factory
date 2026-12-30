#!/usr/bin/env node
// Measures whether a deployment on Cloud Run records which service calls which, before anything is
// built on it. Reads with gcloud and changes nothing. docs/repository-connections.md has the reasons.
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { parseArgs, promisify } from "node:util";

const USAGE =
  "Usage: node scripts/check-connections.mjs --project <id> [--project <id>] [--minutes 60] [--out connections.csv]";
/** Requests that are read of each project. */
const MOST = 50_000;
/** The newest entries may still be on their way. */
const SETTLED_MS = 5 * 60_000;

const run = promisify(execFile);

async function gcloud(...args) {
  const { stdout } = await run("gcloud", [...args, "--format=json"], { maxBuffer: 2 ** 30 });
  return JSON.parse(stdout || "[]");
}

const hostOf = (url) => (URL.canParse(url) ? new URL(url).hostname : undefined);

/** A service, the addresses that are only its own, and what its settings name. */
function readService(project, { metadata, spec, status }) {
  const { serviceAccountName, containers = [] } = spec.template.spec;
  const env = containers.flatMap((container) => container.env ?? []);
  return {
    id: `${project}/${metadata.name}`,
    account: serviceAccountName,
    hosts: [
      status?.url,
      status?.address?.url,
      ...JSON.parse(metadata.annotations?.["run.googleapis.com/urls"] ?? "[]"),
    ].flatMap((url) => hostOf(url) ?? []),
    settings: env.filter(({ value }) => value),
    secrets: env.filter(({ valueFrom }) => valueFrom).length,
  };
}

function readRequest(project, { timestamp, trace, httpRequest, resource }) {
  const start = Date.parse(timestamp);
  return {
    service: `${project}/${resource.labels.service_name}`,
    trace: trace?.split("/").at(-1),
    start,
    end: start + 1000 * (parseFloat(httpRequest?.latency) || 0),
    ip: httpRequest?.remoteIp,
  };
}

/** Which services have the address of which in their settings, by the names of these settings. */
function connectionsInSettings(services) {
  const owners = new Map(services.flatMap(({ id, hosts }) => hosts.map((host) => [host, id])));
  const found = new Map();
  const unlisted = new Map();
  const add = (to, caller, called, name) => {
    const key = `${caller},${called}`;
    to.set(key, (to.get(key) ?? new Set()).add(name));
  };
  for (const { id, settings } of services)
    for (const { name, value } of settings) {
      for (const [host] of value.toLowerCase().matchAll(/[a-z0-9-]+(?:\.[a-z0-9-]+)+/g))
        if (owners.has(host) && owners.get(host) !== id) add(found, id, owners.get(host), name);
      for (const [url] of value.matchAll(/https?:\/\/[^\s"',;<>]+/gi)) {
        const host = hostOf(url);
        if (
          host &&
          !owners.has(host) &&
          !/(^|\.)(googleapis\.com|localhost|127\.0\.0\.1)$/.test(host)
        )
          add(unlisted, id, host, name);
      }
    }
  return { found, unlisted };
}

/**
 * Which requests came from another service: they started while it worked on one with the same trace.
 * A browser that calls two services at once looks the same, except that both have its address. When
 * several services were at work, the log does not say which one it was.
 */
function connectionsInRequests(requests) {
  const traces = Map.groupBy(
    requests.filter(({ trace }) => trace),
    ({ trace }) => trace,
  );
  const found = new Map();
  let unsure = 0;
  for (const together of traces.values())
    for (const { service, start, ip } of together) {
      const callers = together.filter(
        (other) => other.service !== service && other.start < start && start <= other.end,
      );
      if (!callers.length) continue;
      const [caller] = callers;
      if (callers.some((other) => other.service !== caller.service || other.ip === ip)) unsure++;
      else {
        const key = `${caller.service},${service}`;
        found.set(key, (found.get(key) ?? 0) + 1);
      }
    }
  return { found, unsure };
}

const shareOf = (part, all) => `${part} of ${all} (${all ? Math.round((100 * part) / all) : 0}%)`;

async function main() {
  const { values } = parseArgs({
    options: {
      project: { type: "string", multiple: true, default: [] },
      minutes: { type: "string", default: "60" },
      out: { type: "string" },
    },
  });
  const minutes = Number(values.minutes);
  if (!values.project.length || !(minutes > 0)) throw new Error(USAGE);
  const until = Date.now() - SETTLED_MS;
  const [from, to] = [until - minutes * 60_000, until].map((time) => new Date(time).toISOString());

  const services = [];
  const requests = [];
  for (const project of values.project) {
    const listed = await gcloud("run", "services", "list", `--project=${project}`);
    services.push(...listed.map((service) => readService(project, service)));
    const filter = `log_id("run.googleapis.com/requests") AND timestamp>="${from}" AND timestamp<"${to}"`;
    const logged = await gcloud(
      "logging",
      "read",
      filter,
      `--project=${project}`,
      `--limit=${MOST}`,
    );
    if (logged.length === MOST)
      console.log(
        `Only the newest ${MOST} requests of one project were read. Use fewer --minutes.`,
      );
    requests.push(...logged.map((entry) => readRequest(project, entry)));
  }

  const settings = connectionsInSettings(services);
  const calls = connectionsInRequests(requests);
  const busy = new Set(requests.map(({ service }) => service));
  const inUse = [...settings.found.keys()].filter((key) =>
    key.split(",").every((service) => busy.has(service)),
  );
  const accounts = Map.groupBy(services, ({ account }) => account);
  const sum = (counts) => counts.reduce((total, count) => total + count, 0);

  console.log(`Services: ${services.length}
  with an account that no other one has: ${shareOf([...accounts.values()].filter((all) => all.length === 1).length, services.length)}
Settings: ${settings.found.size} connections
  addresses that no listed service has: ${settings.unlisted.size}
  settings from secrets, which were not read: ${sum(services.map(({ secrets }) => secrets))}
Requests in ${minutes} minutes: ${requests.length}, to ${busy.size} services
  with a trace: ${shareOf(requests.filter(({ trace }) => trace).length, requests.length)}
  from a known service: ${shareOf(sum([...calls.found.values()]), requests.length)}, ${calls.found.size} connections
  from a service, but unclear which: ${shareOf(calls.unsure, requests.length)}
Settings against requests
  connections in the settings, both services in use: ${inUse.length}
  of these seen in the requests: ${shareOf(inUse.filter((key) => calls.found.has(key)).length, inUse.length)}
  seen in the requests and not in the settings: ${[...calls.found.keys()].filter((key) => !settings.found.has(key)).length}`);

  if (values.out) {
    const rows = [...new Set([...settings.found.keys(), ...calls.found.keys()])].map(
      (key) =>
        `${key},${[...(settings.found.get(key) ?? [])].join(" ")},${calls.found.get(key) ?? 0}`,
    );
    const others = [...settings.unlisted].map(([key, names]) => `${key},${[...names].join(" ")},`);
    writeFileSync(
      values.out,
      ["caller,called,settings,requests", ...rows.sort(), ...others.sort(), ""].join("\n"),
    );
    console.log(`The connections are in ${values.out}. It has names of services: do not share it.`);
  }
}

main().catch((error) => {
  console.error(error.stderr || error.message);
  process.exit(1);
});
