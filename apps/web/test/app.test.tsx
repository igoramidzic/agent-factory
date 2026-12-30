// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { readToken, writeToken } from "../src/lib/session";
import { stubApi } from "./api";
import "./dom";

it("recovers from an expired session, exchanges and verifies a token, then revokes it on logout", async () => {
  const user = userEvent.setup();
  const identity = {
    id: "me",
    email: "pat@example.com",
    displayName: "Pat Doe",
    isAdmin: false,
  };
  const fetchApi = stubApi({
    "/v1/auth/gitlab": () => Response.json({ token: "af_verified", login: "pat", user: identity }),
    "/v1/me": (options) =>
      new Headers(options?.headers).get("authorization") === "Bearer af_verified"
        ? Response.json({ user: identity })
        : new Response(null, { status: 401 }),
    "/v1/auth/logout": () => Response.json({ ok: true }),
  });
  window.history.replaceState(null, "", "/tasks?scope=mine#chat");
  writeToken("af_expired");
  const { App } = await import("../src/App");
  render(<App />);
  await screen.findByText("Your sign-in has ended. Sign in again.");
  expect(readToken()).toBeNull();

  const token = await screen.findByLabelText("API token");
  await user.type(token, "af_invalid{Enter}");
  await screen.findByText("The API does not accept that token.");
  expect(readToken()).toBeNull();
  await user.clear(token);
  await user.type(token, " gitlab-access {Enter}");
  const account = await screen.findByRole("button", { name: "Account" });
  expect(fetchApi).toHaveBeenCalledWith(
    "/v1/auth/gitlab",
    expect.objectContaining({
      body: JSON.stringify({ token: "gitlab-access" }),
    }),
  );
  expect(readToken()).toBe("af_verified");

  const composer = await screen.findByRole("textbox", { name: "Message" });
  expect(window.location).toMatchObject({ pathname: "/", search: "?scope=mine", hash: "#chat" });
  await user.type(composer, "Draft a change");
  expect((composer as HTMLTextAreaElement).value).toBe("Draft a change");
  await user.click(account);
  await screen.findByText(identity.email);
  expect(screen.queryByRole("menuitem", { name: /tour/i })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: /Codebase Analyst/ })).toBeNull();
  await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
  await screen.findByLabelText("API token");
  const logout = fetchApi.mock.calls.find(([url]) => url === "/v1/auth/logout")?.[1];
  expect(logout).toMatchObject({
    method: "POST",
    headers: { authorization: "Bearer af_verified" },
  });
  expect(readToken()).toBeNull();
  expect(screen.queryByRole("button", { name: "Account" })).toBeNull();
});

it("continues in memory when the browser refuses token storage", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("private");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("private");
  });
  expect(() => writeToken("af_secret")).not.toThrow();
  expect(readToken()).toBeNull();
});

it("redirects a bookmarked task to its chat and links back to the root", async () => {
  window.history.replaceState(null, "", "/tasks/123?tab=changes#file");
  vi.stubGlobal("fetch", async (url: string) =>
    url === "/v1/me"
      ? Response.json({
          user: { id: "me", displayName: "Pat", email: "pat@example.com", isAdmin: false },
        })
      : new Response(null, { status: 404 }),
  );
  writeToken("af_bookmark");
  const { App } = await import("../src/App");
  render(<App />);
  const back = await screen.findByRole("link", { name: "Tasks" });
  expect(window.location).toMatchObject({
    pathname: "/c/123",
    search: "?tab=changes",
    hash: "#file",
  });
  expect(back.getAttribute("href")).toBe("/");
  writeToken(null);
});
