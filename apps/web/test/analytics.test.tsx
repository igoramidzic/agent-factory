// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { createClient, type AgentFactoryClient } from "@af/client/browser";
import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import "./dom";

const fs = vi.hoisted(() => ({ init: vi.fn(), call: vi.fn(), ready: false }));
vi.mock("@fullstory/browser", () => ({
  init: (options: unknown) => {
    fs.ready = true;
    fs.init(options);
  },
  isInitialized: () => fs.ready,
  Fullstory: fs.call,
}));

const user = { id: "u1", email: "pat@example.com", displayName: "Pat Doe", isAdmin: false };
const events = () =>
  fs.call.mock.calls.flatMap(([kind, sent]) => (kind === "trackEvent" ? [sent as unknown] : []));
const kinds = () => fs.call.mock.calls.map(([kind]) => kind as string);

async function load(client: Partial<AgentFactoryClient> = {}) {
  const analytics = await import("../src/lib/analytics");
  const base = createClient({ baseUrl: "", fetch: vi.fn<typeof fetch>() });
  return { ...analytics, client: analytics.trackedClient({ ...base, ...client }) };
}

beforeEach(() => {
  vi.resetModules();
  fs.init.mockReset();
  fs.call.mockReset();
  fs.ready = false;
});

it("sends nothing until it is started, and then the ID of the person without name or email", async () => {
  const { track, trackPage, startAnalytics } = await load();
  track("Early");
  trackPage("/projects");
  expect(fs.call).not.toHaveBeenCalled();

  startAnalytics("o-TEST-na1", user, "/projects");
  trackPage("/projects");
  expect(fs.init).toHaveBeenCalledExactlyOnceWith({ orgId: "o-TEST-na1" });
  expect(fs.call.mock.calls).toEqual([
    ["setIdentity", { uid: "u1", properties: { is_admin: false } }],
    ["setProperties", { type: "page", properties: { pageName: "Projects" } }],
  ]);
});

it("records what worked, without what was said or where", async () => {
  const { client, startAnalytics } = await load({
    createConversation: vi.fn().mockResolvedValue({ id: "c1", title: "secret title" }),
    sendMessage: vi.fn().mockResolvedValue({ id: "c1", turns: 2 }),
    saveFeedback: vi.fn().mockResolvedValue({ feedback: [] }),
    setChatRepositories: vi.fn().mockResolvedValue({ id: "c1" }),
  });
  startAnalytics("o-TEST", user, "/");
  const secret = { tla: "PAY", repo: "secret-repo" };
  const branched = { ...secret, baseBranch: "secret-branch" };
  await client.setChatRepositories("c1", { version: 0, repositories: [secret] });
  await client.setChatRepositories("c1", { version: 1, repositories: [branched, secret] });
  await client.createConversation({
    requestId: "r1",
    prompt: "secret prompt",
    repo: "secret-repo",
    tla: "PAY",
    baseBranch: "secret-branch",
    model: "some-model",
  });
  await client.sendMessage("c1", { text: "secret text", queue: true });
  await client.sendMessage("c1", { text: "yes", turn: { intent: "edit", approvesPlan: 4 } });
  await client.saveFeedback("c1", {
    seq: 3,
    rating: "bad",
    reasons: ["speed"],
    details: "secret details",
  });

  expect(events()).toMatchObject([
    { name: "Chat Repositories Changed", properties: { chat_id: "c1", repositories: 1 } },
    { name: "Chat Branch Changed", properties: { chat_id: "c1", repositories: 2 } },
    {
      name: "Chat Started",
      properties: { chat_id: "c1", model: "some-model", repositories: 1, chosen_branches: 1 },
    },
    { name: "Message Sent", properties: { chat_id: "c1", turn: 2, queued: true } },
    { name: "Plan Accepted", properties: { chat_id: "c1" } },
    { name: "Feedback Given", properties: { rating: "bad", has_details: true } },
  ]);
  expect(JSON.stringify(fs.call.mock.calls)).not.toMatch(/secret|PAY/);
});

it("records a failure by its code and still passes it on", async () => {
  // The modules were loaded anew, and with them the class that is checked for.
  const { ApiError } = await import("@af/client/browser");
  const failure = new ApiError(409, "conflict", "secret-repo changed");
  const { client, startAnalytics } = await load({ cancel: vi.fn().mockRejectedValue(failure) });
  startAnalytics("o-TEST", user, "/");
  await expect(client.cancel("c1")).rejects.toBe(failure);
  expect(events()).toEqual([
    { name: "Action Failed", properties: { action: "cancel", code: "conflict", status: 409 } },
  ]);
});

it("never breaks an action when FullStory does", async () => {
  const { client, startAnalytics } = await load({
    cancel: vi.fn().mockResolvedValue({ id: "c1" }),
  });
  startAnalytics("o-TEST", user, "/");
  fs.call.mockImplementation(() => {
    throw new Error("blocked");
  });
  await expect(client.cancel("c1")).resolves.toEqual({ id: "c1" });
});

it("stops on sign-out and starts again for the next person", async () => {
  const { startAnalytics, stopAnalytics, track } = await load();
  startAnalytics("o-TEST", user, "/");
  stopAnalytics();
  track("Late");
  startAnalytics("o-TEST", { ...user, id: "u2" }, "/");
  expect(fs.init).toHaveBeenCalledOnce();
  expect(kinds()).toEqual(["setIdentity", "shutdown", "restart", "setIdentity"]);
  expect(fs.call).toHaveBeenLastCalledWith("setIdentity", expect.objectContaining({ uid: "u2" }));
});

it("stays off after a shared chat was open, because its link is a secret", async () => {
  const { startAnalytics, trackPage } = await load();
  startAnalytics("o-TEST", user, "/s/token");
  startAnalytics("o-TEST", user, "/");
  trackPage("/");
  expect(fs.init).not.toHaveBeenCalled();
  expect(fs.call).not.toHaveBeenCalled();
});

it("keeps the page itself out of the capture", () => {
  const html = readFileSync(path.resolve(import.meta.dirname, "../index.html"), "utf8");
  expect(html).toContain('<body class="fs-exclude">');
  expect(html).toContain('<title class="fs-exclude">');
});

it.each([undefined, "o-TEST"])("follows the deployment's setting %s", async (fullstoryOrgId) => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url) => {
      switch ((url instanceof Request ? url.url : url.toString()).split("?")[0]) {
        case "/v1/me":
          return Response.json({ user, fullstoryOrgId });
        case "/v1/tasks/stream":
          return new Response('data: {"kind":"sync"}\n\n', {
            headers: { "content-type": "text/event-stream" },
          });
        case "/v1/tasks":
          return Response.json({ tasks: [] });
        case "/v1/catalog":
          return Response.json({ tlas: [] });
        default:
          return new Response(null, { status: 404 });
      }
    }),
  );
  window.history.replaceState(null, "", "/");
  const { App } = await import("../src/App");
  render(<App />);
  await screen.findByRole("button", { name: "Account" });
  if (!fullstoryOrgId) return expect(fs.init).not.toHaveBeenCalled();
  expect(fs.init).toHaveBeenCalledExactlyOnceWith({ orgId: "o-TEST" });
  expect(fs.call).toHaveBeenCalledWith("setProperties", {
    type: "page",
    properties: { pageName: "New Chat" },
  });
});
