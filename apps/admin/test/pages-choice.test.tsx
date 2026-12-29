// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import type { ChoiceView, Watched } from "@af/admin-api";
import type { RepositoryChoice } from "@af/core";
import { describe, expect, it } from "vitest";
import type { Json } from "../src/web/lib/api";
import { ago, HOUR, queue, scope } from "./answers";
import { comeBack, Failure, open, where } from "./open";

const choice = (names: string[], except: string[] = []): RepositoryChoice => ({
  gitlab: { names, except },
  github: { names: [], except: [] },
});
const view = (more: Partial<Json<ChoiceView>> = {}): Json<ChoiceView> => ({
  settings: choice(["acme"]),
  chosen: null,
  by: null,
  at: null,
  hosts: ["gitlab"],
  ...more,
});
const folders: Record<string, object> = {
  "": { groups: ["acme", "other"], repositories: [], partial: false },
  acme: { groups: ["acme/pay"], repositories: ["acme/shop"], partial: true },
  "acme/pay": { groups: [], repositories: ["acme/pay/api"], partial: false },
};
const kept = { kept: 3, dropped: { count: 0, first: [] } };

const start = (more: Parameters<typeof open>[1] = {}) =>
  open("/index/settings", {
    "/index/choice": view(),
    "/index/choice/open": ({ query }) => folders[query.path ?? ""]!,
    "POST /index/choice/effect": kept,
    ...more,
  });
const box = (name: string) => screen.findByRole("checkbox", { name });
const state = async (name: string) => (await box(name)).getAttribute("aria-checked");
const chosen = () => screen.getByRole("group", { name: "Chosen on GitLab" }).textContent;

describe("the choice of repositories", () => {
  it("goes from group to group, and saves what is ticked and left out", async () => {
    const saved = choice(["acme", "other"], ["acme/pay"]);
    const { user, asked } = start({
      "POST /index/choice": view({ chosen: saved, by: "Ada", at: ago(1000) }),
    });
    expect(await screen.findByText(/^This is the default, from the environment\./)).toBeTruthy();
    expect([await state("acme"), await state("other")]).toEqual(["true", "false"]);
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
    expect(save.disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "Open acme" }));
    expect(await screen.findByText(/^There is more than fits here/)).toBeTruthy();
    await user.click(await box("acme/pay"));
    expect([await state("acme"), await state("acme/shop")]).toEqual(["mixed", "true"]);
    await user.click(screen.getByRole("button", { name: "Open acme/pay" }));
    expect(await state("acme/pay/api")).toBe("false");
    await user.click(await box("other"));
    expect(chosen()).toContain("Left outacme/pay");

    await user.click(save);
    expect(await screen.findByText(/^Chosen by Ada/)).toBeTruthy();
    const { body } = asked("/index/choice").find(({ body }) => body)!;
    expect(body).toEqual({ chosen: saved, seen: null });
    expect(save.disabled).toBe(true);
  });

  it("says what the index loses, and does not save nothing", async () => {
    const { user } = start({
      "POST /index/choice/effect": { kept: 1, dropped: { count: 3, first: ["acme/a", "acme/b"] } },
    });
    await user.click(await box("other"));
    expect((await screen.findByRole("status")).textContent).toContain(
      "removes 3 repositories from the index: acme/a, acme/b and 1 other.",
    );
    await user.click(screen.getByRole("button", { name: "Remove acme" }));
    await user.click(screen.getByRole("button", { name: "Remove other" }));
    expect(screen.getByText("Nothing is chosen.")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(await state("acme")).toBe("true");
  });

  it("can be saved once somebody was told what the index loses, or that nobody knows", async () => {
    let answer!: (effect: unknown) => void;
    const { user } = start({
      "POST /index/choice/effect": () => new Promise((resolve) => (answer = resolve)),
    });
    await user.click(await box("other"));
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
    expect(save.disabled).toBe(true);
    await waitFor(() => expect(answer).toBeDefined());
    answer(new Failure(503, { message: "timeout", area: "index", problem: "slow" }));
    const unknown = /^What the next run removes from the index could not be found out\. timeout$/;
    expect(await screen.findByText(unknown)).toBeTruthy();
    expect(save.disabled).toBe(false);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(save.disabled).toBe(true));
    answer({ kept: 1, dropped: { count: 1, first: ["acme/shop"] } });
    expect(
      await screen.findByText(/removes 1 repository from the index: acme\/shop\.$/),
    ).toBeTruthy();
    expect(save.disabled).toBe(false);
    expect(screen.queryByText(unknown)).toBeNull();
  });

  it("stays as somebody left it when the page cannot ask again", async () => {
    let slow = false;
    const { user } = start({
      "/index/choice": () =>
        slow ? new Failure(503, { message: "timeout", area: "index", problem: "slow" }) : view(),
    });
    await user.click(await box("other"));
    slow = true;
    await comeBack();
    expect(await screen.findByText("The database took too long to answer")).toBeTruthy();
    expect(chosen()).toContain("other");
    slow = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText(/took too long/)).toBeNull());
    expect(chosen()).toContain("other");
  });

  it("finds by name, and takes a path that no list shows", async () => {
    const { user, asked } = start({
      "/index/choice": view({ hosts: ["gitlab", "github"] }),
      "/index/choice/open": new Failure(409, { message: "Nobody is signed in there." }),
      "/index/choice/find": { groups: [], repositories: ["acme/pay/api"], partial: false },
    });
    await waitFor(() => expect(screen.getAllByText("Nobody is signed in there.").length).toBe(2));
    await user.type(screen.getByRole("searchbox"), "api");
    await waitFor(() =>
      expect(screen.getAllByRole("checkbox", { name: "acme/pay/api" }).length).toBe(2),
    );
    expect(asked("/index/choice/find")[0]!.query).toEqual({ host: "gitlab", text: "api" });

    const path = screen.getByRole("textbox", { name: "Path of a group or repository" });
    await user.type(path, "https://git.example.test/hidden{Enter}");
    expect(screen.getByText(/^This is not a path on GitLab/)).toBeTruthy();
    await user.clear(path);
    await user.type(path, "hidden/tools/{Enter}");
    expect(chosen()).toContain("hidden/tools");
    await user.click(screen.getByRole("button", { name: "GitHub" }));
    await user.type(path, "octo{Enter}");
    const github = screen.getByRole("group", { name: "Chosen on GitHub" });
    expect(within(github).getByText("octo")).toBeTruthy();
  });

  it("goes back to the default, unless somebody else was faster", async () => {
    const at = ago(HOUR);
    const { user, asked } = start({
      "/index/choice": view({ chosen: choice(["other"]), by: null, at }),
      "POST /index/choice": new Failure(409, { message: "Somebody else has changed this." }),
    });
    await user.click(await screen.findByRole("button", { name: "Use the default again" }));
    expect(chosen()).toContain("acme");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Somebody else has changed this.")).toBeTruthy();
    expect(asked("/index/choice").find(({ body }) => body)!.body).toEqual({
      chosen: null,
      seen: at,
    });
  });

  it("is a step away from what auto review watches, which can be nothing", async () => {
    const watched: Json<Watched> = {
      service: { running: false, lookedAt: ago(HOUR), idle: true },
      scopes: [scope({ watched: false })],
    };
    const { user } = open("/reviews/repositories", {
      "/reviews/watched": watched,
      "/reviews/projects": { total: 0, rows: [] },
      "/reviews/choice": view({ settings: null }),
      "/reviews/choice/open": folders[""]!,
      "POST /reviews/choice": view({ settings: null, chosen: choice([]), at: ago(1000) }),
      "/reviews/queue": queue(),
    });
    const heading = { name: "Auto review watches nothing yet" };
    expect(await screen.findByRole("heading", heading)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Auto review is not running" })).toBeNull();
    await user.click(screen.getAllByRole("link", { name: "Choose repositories" })[0]!);
    expect(where()).toBe("/reviews/settings");
    expect(await screen.findByText(/^Nobody has chosen anything yet/)).toBeTruthy();
    await user.click(await box("acme"));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false);
  });
});
