// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { Skill } from "@af/core/api-contract";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { toast, Toaster } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { ComposerDock } from "../src/components/composer-dock";
import { TaskComposer } from "../src/components/task-composer";
import { draftKey, readDraft } from "../src/lib/drafts";
import { SettingsPage } from "../src/pages/settings";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const at = "2026-12-25T12:00:00.000Z";
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const skill = (n: number, name: string, more?: Partial<Skill>): Skill => ({
  id: id(n),
  name,
  description: `Does ${name}.`,
  instructions: `Steps for ${name}.`,
  version: 1,
  createdAt: at,
  updatedAt: at,
  ...more,
});

afterEach(() => {
  act(() => void toast.dismiss());
  localStorage.clear();
});

/** A service that holds the skills, as far as the page can tell. */
function service(...saved: Skill[]) {
  let state = saved;
  let next = 5;
  return {
    skills: vi.fn(async () =>
      state
        .map(({ instructions: _, ...summary }) => summary)
        .sort((a, b) => (a.name < b.name ? -1 : 1)),
    ),
    skill: vi.fn(async (id: string) => state.find((entry) => entry.id === id)!),
    saveSkill: vi.fn<AgentFactoryClient["saveSkill"]>(async (input) => {
      const before = "id" in input ? state.find((entry) => entry.id === input.id) : undefined;
      const result = before
        ? { ...before, ...input, version: before.version + 1 }
        : skill(next++, input.name, input);
      state = [...state.filter((entry) => entry !== before), result];
      return result;
    }),
    deleteSkill: vi.fn(async (id: string) => {
      const gone = state.find((entry) => entry.id === id)!;
      state = state.filter((entry) => entry !== gone);
      return gone;
    }),
  };
}

function openSettings(client: Partial<AgentFactoryClient>) {
  renderPage(
    <>
      <Routes>
        <Route path="settings/skills" element={<SettingsPage />} />
      </Routes>
      <Toaster />
    </>,
    { path: "*", route: "/settings/skills", client },
  );
  return userEvent.setup();
}
const names = async () =>
  within(await screen.findByRole("list", { name: "Skills" }))
    .getAllByRole("listitem")
    .map((row) => row.querySelector("p")!.textContent);

it("writes a skill by hand, and says what is wrong before saving it", async () => {
  const api = service();
  const user = openSettings(api);
  await screen.findByText(/No skills yet/);
  await user.click(screen.getByRole("button", { name: "New skill" }));
  const form = within(screen.getByRole("dialog", { name: "New skill" }));
  const name = form.getByRole("textbox", { name: "Name" });
  expect(document.activeElement).toBe(name);
  await user.type(name, "Share");
  await user.click(form.getByRole("button", { name: "Create skill" }));
  form.getByText("This name is already a command. Choose another.");
  form.getByText("Write the instructions.");
  expect(document.activeElement).toBe(name);
  expect(api.saveSkill).not.toHaveBeenCalled();

  await user.clear(name);
  await user.type(name, "Fix  my Tests!");
  expect((name as HTMLInputElement).value).toBe("fix-my-tests");
  await user.type(form.getByRole("textbox", { name: "Description" }), "Fixes tests.");
  await user.type(form.getByRole("textbox", { name: "Instructions" }), "Run them.{Enter}Fix.");
  await user.click(form.getByRole("button", { name: "Create skill" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.saveSkill).toHaveBeenCalledWith({
    name: "fix-my-tests",
    description: "Fixes tests.",
    instructions: "Run them.\nFix.",
  });
  expect(await names()).toEqual(["/fix-my-tests"]);
  screen.getByText("1 of 30");
  expect(
    screen.getByRole("link", { name: "Use in a new chat: fix-my-tests" }).getAttribute("href"),
  ).toBe("/?skill=fix-my-tests");
});

it("edits a skill as it was read, and keeps the form when saving fails", async () => {
  const api = service(skill(1, "review", { version: 3 }));
  api.saveSkill.mockRejectedValueOnce(new Error("This skill was changed in the meantime."));
  const user = openSettings(api);
  await user.click(await screen.findByRole("button", { name: "Edit skill: review" }));
  const form = within(screen.getByRole("dialog", { name: "Edit skill" }));
  const text = await form.findByRole("textbox", { name: "Instructions" });
  expect((text as HTMLTextAreaElement).value).toBe("Steps for review.");
  await user.type(text, " Be kind.");
  await user.click(form.getByRole("button", { name: "Save changes" }));
  await form.findByText("This skill was changed in the meantime.");
  await user.click(form.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.saveSkill).toHaveBeenLastCalledWith({
    id: id(1),
    version: 3,
    name: "review",
    description: "Does review.",
    instructions: "Steps for review. Be kind.",
  });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit skill: review" }));
});

it("deletes a skill and puts it back", async () => {
  const api = service(skill(1, "review"), skill(2, "fix-tests"));
  const user = openSettings(api);
  expect(await names()).toEqual(["/fix-tests", "/review"]);
  await user.click(screen.getByRole("button", { name: "Delete skill: review" }));
  await waitFor(async () => expect(await names()).toEqual(["/fix-tests"]));
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(async () => expect(await names()).toEqual(["/fix-tests", "/review"]));
  expect(api.saveSkill).toHaveBeenCalledWith({
    name: "review",
    description: "Does review.",
    instructions: "Steps for review.",
  });
});

const draft = draftKey("", "me");
function openChat(route = "/", ...saved: Skill[]) {
  const client = {
    ...service(...saved),
    projects: async () => [],
    createConversation: vi.fn(async () => taskDetail({ id: "chat", workflow: "conversation" })),
    catalog: async () => ({
      tlas: [],
      workspaceEnvironments: true,
      projects: true,
      chatWorkspace: true,
      chatModes: true,
      conversationsAvailable: true,
      executionAvailable: true,
      editingAvailable: true,
      taskModels: { available: ["a", "b"], default: "a" },
    }),
  } satisfies Partial<AgentFactoryClient>;
  renderPage(
    <ComposerDock>
      <Routes>
        <Route path="/" element={<TaskComposer />} />
        <Route path="/c/:id" element={<h1>The chat</h1>} />
      </Routes>
    </ComposerDock>,
    { path: "*", route, client },
  );
  return { client, user: userEvent.setup() };
}
const box = () => screen.getByRole("textbox", { name: "Message" });
const chip = () => box().querySelector<HTMLElement>("[data-chip=skill]");

it("starts a message with a skill from the slash menu, after the commands", async () => {
  const { client, user } = openChat("/", skill(1, "fix-tests"), skill(2, "mock-api"));
  await user.type(box(), "/");
  await screen.findByRole("option", { name: /fix-tests/ });
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
    "model Model settings",
    "fix-tests Does fix-tests.",
    "mock-api Does mock-api.",
  ]);
  // A command runs. A skill is inserted, so there is room to say more.
  await user.type(box(), "f");
  expect(screen.getByRole("button", { name: "Insert" })).toBeTruthy();
  await user.keyboard("{Enter}");
  expect(readDraft(draft).text).toBe("/fix-tests ");
  expect(chip()?.textContent).toBe("fix-tests");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(client.createConversation).not.toHaveBeenCalled();

  await user.keyboard("in billing");
  expect(readDraft(draft).text).toBe("/fix-tests in billing");
  await user.keyboard("{Enter}");
  await screen.findByRole("heading", { name: "The chat" });
  expect(client.createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ prompt: "/fix-tests in billing" }),
  );
});

it("removes a skill as one piece, and undoes picking it", async () => {
  const { user } = openChat("/", skill(1, "fix-tests"));
  await user.type(box(), "/fix");
  await screen.findByRole("option", { name: /fix-tests/ });
  await user.keyboard("{Tab}");
  await waitFor(() => expect(chip()).toBeTruthy());
  await user.keyboard("{Control>}z{/Control}");
  expect(readDraft(draft).text).toBe("/fix");
  await user.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
  await waitFor(() => expect(chip()).toBeTruthy());
  await user.keyboard("{Backspace}");
  expect(readDraft(draft).text).toBe("");
});

it("keeps the skill apart from words typed right after it", async () => {
  const { user } = openChat("/?skill=fix-tests", skill(1, "fix-tests"));
  await waitFor(() => expect(chip()).toBeTruthy());
  act(() => {
    box().focus();
    window.getSelection()!.collapse(box(), 1);
  });
  await user.keyboard("now");
  expect(readDraft(draft).text).toBe("/fix-tests now ");
  expect(chip()).toBeTruthy();
});

it("opens a new chat with the skill a link names, and shows only real skills as one", async () => {
  openChat("/?skill=fix-tests", skill(1, "fix-tests"));
  await waitFor(() => expect(chip()?.textContent).toBe("fix-tests"));
  expect(readDraft(draft).text).toBe("/fix-tests ");
});

it("leaves an unknown name as text", async () => {
  const { client } = openChat("/?skill=deploy", skill(1, "fix-tests"));
  await waitFor(() => expect(client.skills).toHaveBeenCalled());
  expect(box().tagName).toBe("TEXTAREA");
  expect((box() as HTMLTextAreaElement).value).toBe("/deploy ");
});
