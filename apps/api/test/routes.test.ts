import { readFileSync } from "node:fs";
import type { HTTPMethods } from "fastify";
import { expect, it, onTestFinished } from "vitest";
import { buildApp, type AppOptions } from "../src/app";

const quiet = async () => async () => {};
/** Everything a deployment can turn on. The parts are never called, since nobody is signed in. */
const everything = {
  store: { onEvent: quiet, onTaskChange: quiet },
  chat: { publishes: ["gitlab"] },
  gitlabEnabled: true,
  gitlab: {},
  gitlabSignIn: {},
  oidcSignIn: {},
  github: {},
  analyst: {},
  reviews: {},
  requests: {},
  requestHosts: {},
  suggestions: {},
  sideChats: {},
  memoryModel: () => {},
  jiraDemo: {},
  transcription: { transcriber: { sampleRate: 16_000 } },
} as unknown as AppOptions;

/** The tables in the guides. A method counts for the paths that follow it, up to the next one. */
function documented() {
  const guides = ["workspace-api.md", "gitlab-reviews.md"].map((name) =>
    readFileSync(new URL("../../../docs/" + name, import.meta.url), "utf8"),
  );
  const rows = guides.join("\n").match(/^\|.*$/gm) ?? [];
  return rows.flatMap((row) => {
    const routes: { method: HTTPMethods; path: string }[] = [];
    let methods: string[] = [];
    let used = false;
    for (const [, method, path] of row.matchAll(
      /\b(GET|POST|PUT|DELETE)\b|[` ](\/[a-z][\w:/-]*)/g,
    )) {
      if (method) methods = used ? [method] : [...methods, method];
      else for (const method of methods) routes.push({ method, path: path! });
      used = !method;
    }
    return routes;
  });
}

it("serves what the guides list, and only sign-in to someone it does not know", async () => {
  const apps = await Promise.all(
    ["token", "local"].map((id) =>
      buildApp({ ...everything, auth: { id, authenticate: async () => null } }),
    ),
  );
  onTestFinished(async () => {
    await Promise.all(apps.map((app) => app.close()));
  });
  const routes = documented();
  expect(routes.length).toBeGreaterThan(80);
  const missing: string[] = [];
  const open: string[] = [];
  for (const { method, path } of routes) {
    const route = `${method} ${path}`;
    const serving = apps.filter((app) => app.hasRoute({ method, url: "/v1" + path }));
    if (!serving.length) missing.push(route);
    for (const app of serving) {
      const url = "/v1" + path.replace(/:\w+/g, "1");
      const { statusCode } = await app.inject({ method, url });
      if (statusCode !== 401 && !open.includes(route)) open.push(route);
    }
  }
  expect(missing).toEqual([]);
  expect(open.sort()).toEqual([
    "GET /auth/gitlab/oauth",
    "GET /auth/oidc",
    "GET /plugins/jira/callback",
    "POST /auth/gitlab",
    "POST /auth/gitlab/oauth",
    "POST /auth/oidc",
  ]);
});
