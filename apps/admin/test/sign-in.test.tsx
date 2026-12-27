// @vitest-environment jsdom
import { TOKEN_KEY } from "@af/core/browser-session";
import { screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { app } from "./answers";
import { Failure, open } from "./open";

const refused = () => new Failure(401, { message: "Sign in first." });

it("sends the sign-in of the chats along, if there is one", async () => {
  open("/");
  await screen.findByRole("heading", { name: "Overview" });
  localStorage.setItem(TOKEN_KEY, "af_ada");
  const sent = vi.fn(async () => Response.json(app));
  vi.stubGlobal("fetch", sent);
  const { get } = await import("../src/web/lib/api");
  await get("/app");
  expect(sent).toHaveBeenLastCalledWith(
    "/api/app",
    expect.objectContaining({ headers: { Authorization: "Bearer af_ada" } }),
  );
  localStorage.clear();
  await get("/app");
  expect(sent).toHaveBeenLastCalledWith("/api/app", expect.objectContaining({ headers: {} }));
});

it("asks to sign in where the chats are, and then asks for nothing more", async () => {
  const { asked } = open("/", { "/app": refused(), "/overview": refused() });
  expect(await screen.findByRole("heading", { name: "Sign in first" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Go to the chats" }).getAttribute("href")).toBe("/");
  expect(asked("/overview").length).toBe(1);
});

it("finds the addresses and the chats from the path that it is served under", async () => {
  const base = document.head.appendChild(document.createElement("base"));
  base.href = "/boxes/admin/";
  vi.resetModules();
  const { BASE, get } = await import("../src/web/lib/api");
  const { chatsAddress } = await import("../src/web/pages/sign-in");
  base.remove();
  const sent = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", sent);
  await get("/overview");
  expect(BASE).toBe("/boxes/admin");
  expect(sent).toHaveBeenCalledWith("/boxes/admin/api/overview", expect.anything());
  expect(chatsAddress).toBe("/boxes/");
});
