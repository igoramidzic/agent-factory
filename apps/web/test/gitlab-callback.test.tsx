// @vitest-environment jsdom
import { connectGitLabRequestSchema } from "@af/core/api-contract";
import { render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import "./dom";

/** Back in the app after GitLab's own sign-in, which connects the plugin. */

afterEach(() => {
  history.replaceState(null, "", "/");
  vi.resetModules();
});

const pending = {
  provider: "gitlab-plugin",
  state: "abc",
  userId: "pat",
  chat: "the-chat",
  redirectUri: location.href,
  verifier: "v".repeat(64),
  nonce: "n".repeat(24),
};

async function open({ userId = "pat", refused = false, search = "?code=temporary&state=abc" }) {
  const api = vi.fn<typeof fetch>(async (url) => {
    switch ((url instanceof Request ? url.url : url.toString()).split("?")[0]) {
      case "/v1/me":
        return Response.json({
          user: { id: userId, displayName: "Pat", email: "pat@example.org", isAdmin: false },
        });
      case "/v1/plugins/gitlab/connect":
        return refused
          ? Response.json(
              { error: { code: "gitlab_in_use", message: "Someone else has it." } },
              { status: 409 },
            )
          : Response.json({ ok: true });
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
  });
  vi.stubGlobal("fetch", api);
  localStorage.setItem("agent-factory.token", "af_verified");
  sessionStorage.setItem("af.redirect-sign-in", JSON.stringify(pending));
  history.replaceState(null, "", "/" + search);
  const failed = vi.spyOn(toast, "error");
  const { takeResumed } = await import("../src/lib/redirect-sign-in");
  const { App } = await import("../src/App");
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  await screen.findByRole("button", { name: "Account" });
  expect(location.search).toBe("");
  const sent = api.mock.calls.filter(([url]) => url === "/v1/plugins/gitlab/connect");
  return { sent, takeResumed, failed };
}

it("connects the account once, and lets the chat go on", async () => {
  const { sent, takeResumed } = await open({});
  await screen.findByText("GitLab connected.");
  expect(sent).toHaveLength(1);
  const body: unknown = JSON.parse(sent[0]![1]!.body as string);
  expect(connectGitLabRequestSchema.parse(body)).toEqual({
    code: "temporary",
    codeVerifier: pending.verifier,
    redirectUri: pending.redirectUri,
  });
  expect(takeResumed("the-chat")).toBe(true);
});

it("says why it was refused, and the chat waits", async () => {
  const { takeResumed } = await open({ refused: true });
  await screen.findByText(/Someone else has it\./);
  expect(takeResumed("the-chat")).toBe(false);
});

it.each([
  ["someone else is signed in by now", { userId: "sam" }],
  ["they said no at GitLab", { search: "?error=access_denied&state=abc" }],
  ["it was not started here", { search: "?code=forged&state=other" }],
])("connects nothing when %s", async (_, given) => {
  const { sent, takeResumed, failed } = await open(given);
  expect(failed.mock.calls).toEqual([["GitLab was not connected. Try again."]]);
  expect(sent).toHaveLength(0);
  expect(takeResumed("the-chat")).toBe(false);
});
