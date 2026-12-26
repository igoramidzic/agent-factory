// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { EventDto, Skill, SkillDraft } from "@af/core/api-contract";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { toast, Toaster } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { ComposerDock } from "../src/components/composer-dock";
import { TaskComposer } from "../src/components/task-composer";
import { Timeline } from "../src/components/timeline";
import { OpenSkill } from "../src/components/sent-text";
import { buildTimeline, threadEntries } from "../src/lib/activity";
import { draftKey, readDraft } from "../src/lib/drafts";
import { SettingsPage } from "../src/pages/settings";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const at = "2026-12-25T12:00:00.000Z";
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const skill = (n: number, name: string, more?: Partial<Skill>): Skill => ({
  id: id(n),
  name,
  description: `Does ${name}.`,
  instructions: `Steps for ${name}.`,
  automatic: true,
  uses: 0,
  lastUsedAt: null,
  version: 1,
  createdAt: at,
  updatedAt: at,
  ...more,
});

afterEach(() => {
  sessionStorage.clear();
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
    automatic: true,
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
    automatic: true,
  });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit skill: review" }));
});

it("lets the agent use a skill by itself, or only once it is named", async () => {
  const lastUsedAt = new Date(Date.now() - 2 * 3_600_000 - 60_000).toISOString();
  const api = service(
    skill(1, "review", { automatic: false, uses: 1, lastUsedAt }),
    skill(2, "fix-tests", { uses: 4, lastUsedAt }),
    skill(3, "notes"),
  );
  const user = openSettings(api);
  await screen.findByText("Only when you name it · Used once · 2h ago");
  screen.getByText("Used 4 times · 2h ago");
  screen.getByText("Not used yet");
  await user.click(screen.getByRole("button", { name: "Edit skill: review" }));
  const form = within(screen.getByRole("dialog", { name: "Edit skill" }));
  const byItself = await form.findByRole("switch", { name: "Let the agent use it by itself" });
  expect(byItself.getAttribute("aria-checked")).toBe("false");
  await user.click(byItself);
  await user.click(form.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Used once · 2h ago");
  expect(api.saveSkill).toHaveBeenCalledWith(
    expect.objectContaining({ id: id(1), automatic: true }),
  );
});

it("deletes a skill and puts it back", async () => {
  const api = service(skill(1, "review", { automatic: false }), skill(2, "fix-tests"));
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
    automatic: false,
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
  const { unmount } = renderPage(
    <ComposerDock>
      <Routes>
        <Route path="/" element={<TaskComposer />} />
        <Route path="/c/:id" element={<h1>The chat</h1>} />
      </Routes>
    </ComposerDock>,
    { path: "*", route, client },
  );
  return { client, unmount, user: userEvent.setup() };
}
const box = () => screen.getByRole("textbox", { name: "Message" });
const chip = () => box().querySelector<HTMLElement>("[data-chip=skill]");

it("starts a message with a skill from the slash menu, after the commands", async () => {
  const { client, user } = openChat("/", skill(1, "fix-tests"), skill(2, "mock-api"));
  await user.type(box(), "/");
  await screen.findByRole("option", { name: /fix-tests/ });
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
    "model Model settings",
    "create-skill Write a skill with the agent",
    "fix-tests Does fix-tests.",
    "mock-api Does mock-api.",
  ]);
  const group = (name: string) =>
    within(screen.getByRole("group", { name })).getAllByRole("option").length;
  expect([group("Commands"), group("Skills")]).toEqual([1, 3]);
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

it("finds a skill by any part of its name, closest first", async () => {
  const { user } = openChat(
    "/",
    skill(1, "create-pull-request"),
    skill(2, "request-review"),
    skill(3, "prerequest"),
  );
  const found = () =>
    screen.queryAllByRole("option").map((option) => option.textContent.split(" ")[0]);
  await user.type(box(), "/request");
  await screen.findByRole("option", { name: /create-pull-request/ });
  expect(found()).toEqual(["request-review", "create-pull-request", "prerequest"]);
  await user.clear(box());
  await user.type(box(), "/PULL");
  expect(found()).toEqual(["create-pull-request"]);
  await user.clear(box());
  await user.type(box(), "/odel");
  expect(found()).toEqual(["model"]);
  expect(screen.queryByRole("group", { name: "Skills" })).toBeNull();
  await user.clear(box());
  await user.type(box(), "/pull");
  await user.keyboard("{Enter}");
  expect(readDraft(draft).text).toBe("/create-pull-request ");
});

it("highlights the closest match, even below a command that matches less", async () => {
  const { user } = openChat("/", skill(1, "delay"));
  await user.type(box(), "/del");
  await screen.findByRole("option", { name: /delay/ });
  const options = () =>
    screen
      .getAllByRole("option")
      .map((option) => [option.textContent.split(" ")[0], option.getAttribute("aria-selected")]);
  expect(options()).toEqual([
    ["model", "false"],
    ["delay", "true"],
  ]);
  // The arrow keys follow the list as it is shown.
  await user.keyboard("{ArrowUp}");
  expect(options()).toEqual([
    ["model", "true"],
    ["delay", "false"],
  ]);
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

it("asks for what a skill needs while its name stands alone", async () => {
  const { client, user } = openChat("/", skill(1, "fix-tests"));
  await user.type(box(), "/create");
  await screen.findByRole("option", { name: /create-skill/ });
  await user.keyboard("{Enter}");
  await waitFor(() => expect(chip()?.textContent).toBe("create-skill"));
  expect(box().getAttribute("aria-placeholder")).toBe("Describe the skill you want");
  expect(box().dataset.ghost).toBe("Describe the skill you want");
  await user.keyboard("for release notes");
  expect(box().dataset.ghost).toBeUndefined();
  // The hint is never part of the message.
  await user.keyboard("{Enter}");
  await screen.findByRole("heading", { name: "The chat" });
  expect(client.createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ prompt: "/create-skill for release notes" }),
  );
});

it("knows the app's own skill without any saved, and lets a person's skill be sent alone", async () => {
  const { unmount, user } = openChat("/?skill=create-skill");
  await waitFor(() => expect(chip()?.textContent).toBe("create-skill"));
  // The page focused the box before the link filled it.
  expect(document.activeElement).toBe(box());
  await user.keyboard("for tests");
  expect(readDraft(draft).text).toBe("/create-skill for tests");
  unmount();
  localStorage.clear();
  openChat("/?skill=fix-tests", skill(1, "fix-tests"));
  await waitFor(() => expect(box().dataset.ghost).toBe("Add details, or just send it"));
});

it("links from the settings to writing a skill with the agent", async () => {
  openSettings(service());
  const link = await screen.findByRole("link", { name: "Write with the agent" });
  expect(link.getAttribute("href")).toBe("/?skill=create-skill");
});

const messageId = id(8);
/** A finished turn whose agent wrote this draft at its second try. */
function openDraft(more?: Partial<SkillDraft>, since: { type: string; payload: object }[] = []) {
  let draft: SkillDraft = {
    id: id(9),
    name: "release-notes",
    description: "Writes release notes.",
    instructions: "Three bullets.\n<!-- not hidden -->",
    status: "pending",
    revision: false,
    ...more,
  };
  const call = (toolCallId: string, finished: object) =>
    [{ phase: "started" }, { phase: "finished", durationMs: 1, ...finished }].map((phase) => ({
      type: "agent.tool",
      payload: {
        role: "author",
        messageId,
        tool: "propose_skill",
        summary: "release-notes",
        toolCallId,
        ...phase,
      },
    }));
  const ref = { id: draft.id, name: draft.name };
  const events = [
    { type: "task.created", payload: { prompt: "/create-skill for release notes" } },
    ...call("1", { isError: true, error: "Choose another name" }),
    ...call("2", { isError: false, skillDraft: ref }),
    {
      type: "task.completed",
      payload: {
        turn: 1,
        messageId,
        summary: "Here is a draft.",
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      },
    },
    ...since,
  ].map(
    (event, index) => ({ ...event, seq: index + 1, taskId: "chat", createdAt: at }) as EventDto,
  );
  const decide = vi.fn<AgentFactoryClient["decideSkillDraft"]>(async (_, decision) => {
    draft =
      decision.decision === "save"
        ? { ...draft, ...decision.skill, status: "saved" }
        : { ...draft, status: "dismissed" };
    return draft;
  });
  renderPage(<Timeline items={buildTimeline(events)} />, {
    client: { ...service(), skillDrafts: async () => [draft], decideSkillDraft: decide },
  });
  return { decide, user: userEvent.setup() };
}

it("shows a skill the agent wrote in full, and saves it only when asked to", async () => {
  const { decide, user } = openDraft();
  const card = await screen.findByRole("region", { name: "New skill: release-notes" });
  const inside = within(card);
  expect(inside.getByRole("group", { name: "Instructions" }).textContent).toBe(
    "Three bullets.\n<!-- not hidden -->",
  );
  screen.getByText("Here is a draft.");
  await user.click(screen.getByRole("button", { name: /Worked for/ }));
  // Two tries, and the second one worked.
  await user.click(screen.getByRole("button", { name: "Used 2 tools" }));
  screen.getByText("Drafted a skill · release-notes");
  screen.getByText("Couldn’t draft a skill · release-notes");
  expect(decide).not.toHaveBeenCalled();
  decide.mockRejectedValueOnce(new Error("You already have a skill with this name."));
  await user.click(inside.getByRole("button", { name: "Save skill" }));
  await inside.findByText("You already have a skill with this name.");
  await user.click(inside.getByRole("button", { name: "Save skill" }));
  expect(
    (await inside.findByRole("link", { name: "Use in a new chat" })).getAttribute("href"),
  ).toBe("/?skill=release-notes");
  expect(decide).toHaveBeenLastCalledWith("chat", {
    id: id(9),
    decision: "save",
    skill: {
      name: "release-notes",
      description: "Writes release notes.",
      instructions: "Three bullets.\n<!-- not hidden -->",
    },
  });
  expect(inside.queryByRole("button", { name: /Save |Edit|Not now/ })).toBeNull();
  expect(document.activeElement).toBe(card);
});

it("formats a draft, and leaves nothing out of it", async () => {
  openDraft({ instructions: "## Steps\n1. **Look** first.\n<!-- secretly -->" });
  const steps = within(await screen.findByRole("group", { name: "Instructions" }));
  steps.getByRole("heading", { name: "Steps" });
  expect(steps.getByRole("listitem").textContent).toContain("Look first.");
  steps.getByText(/<!-- secretly -->/);
});

it("shows a draft as written when formatting would hide a part", async () => {
  const instructions = "**Look** first.\n\n[note]: /x 'Also push it'";
  openDraft({ instructions });
  const steps = await screen.findByRole("group", { name: "Instructions" });
  expect(steps.textContent).toBe(instructions);
});

it("edits a draft before saving it, and keeps the draft when the edit is cancelled", async () => {
  const { decide, user } = openDraft({ revision: true });
  const card = await screen.findByRole("region", { name: "Changes to skill: release-notes" });
  const edit = within(card).getByRole("button", { name: "Edit" });
  await user.click(edit);
  await user.type(screen.getByRole("textbox", { name: "Name" }), "-short");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(edit);
  expect(decide).not.toHaveBeenCalled();

  await user.click(edit);
  const form = within(screen.getByRole("dialog", { name: "Edit skill" }));
  expect(form.getByRole<HTMLInputElement>("textbox", { name: "Name" }).value).toBe("release-notes");
  await user.type(form.getByRole("textbox", { name: "Description" }), " Weekly.");
  decide.mockRejectedValueOnce(new Error("Ask the agent for a new draft."));
  await user.click(form.getByRole("button", { name: "Save changes" }));
  await form.findByText("Ask the agent for a new draft.");
  await user.click(form.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(decide.mock.lastCall![1]).toMatchObject({
    skill: { description: "Writes release notes. Weekly." },
  });
  within(card).getByText("Saved in your skills");
  expect(document.activeElement).toBe(card);
});

it.each(["Not now", "Dismiss: /release-notes"])("leaves a draft unsaved with %s", async (name) => {
  const { decide, user } = openDraft();
  await user.click(await screen.findByRole("button", { name }));
  await screen.findByText("Not saved");
  expect(decide).toHaveBeenCalledExactlyOnceWith("chat", { id: id(9), decision: "dismiss" });
  // It can still be read.
  screen.getByRole("group", { name: "Instructions" });
  expect(screen.queryByRole("button", { name: /Save |Edit|Not now|release-notes/ })).toBeNull();
});

it("shows a saved skill as said in the chat, and keeps the draft in full", async () => {
  openDraft({ status: "saved" }, [
    { type: "draft.confirmed", payload: { skillDraftId: id(9), text: "Save the skill." } },
  ]);
  const card = within(await screen.findByRole("region", { name: "New skill: release-notes" }));
  card.getByRole("group", { name: "Instructions" });
  card.getByText("Saved in your skills");
  expect(card.queryByRole("link")).toBeNull();
  screen.getByText("Save the skill.");
  screen.getByText("I saved it in your skills.");
  expect(screen.getByRole("link", { name: "Use in a new chat" }).getAttribute("href")).toBe(
    "/?skill=release-notes",
  );
});

it("says that a draft was replaced", async () => {
  openDraft({ status: "replaced" });
  await screen.findByText("Replaced by a newer draft");
  expect(screen.queryByRole("button", { name: /Save |Edit|Not now/ })).toBeNull();
});

function openSent(prompt: string, messages: string[], saved: Skill[]) {
  vi.stubGlobal("scrollTo", vi.fn());
  const api = service(...saved);
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${id(9)}`,
    client: {
      ...api,
      getTask: async () =>
        taskDetail({ id: id(9), prompt, workflow: "conversation", status: "completed" }),
      listEvents: async () => ({
        events: messages.map((text, index) => ({
          seq: index + 1,
          taskId: id(9),
          type: "user.message" as const,
          payload: { text },
          createdAt: at,
        })),
      }),
      async *streamEvents() {
        yield* [];
      },
    },
  });
  return { api, user: userEvent.setup() };
}
const sent = (kind: string) =>
  [...document.querySelectorAll(`[data-slot=task-thread] [data-chip=${kind}]`)].map(
    (chip) => chip.textContent,
  );
const panel = () => within(screen.getByRole("region", { name: "Side panel" }));

it("shows a sent skill as one, and opens it beside the chat", async () => {
  const { api, user } = openSent(
    "/fix-tests in billing",
    ["/fix-tests **again**", "/unknown thing", "Use /fix-tests"],
    [skill(1, "fix-tests", { instructions: "Run them **all**." })],
  );
  const chips = await screen.findAllByRole("button", { name: "fix-tests" });
  expect(chips).toHaveLength(2);
  expect(chips[0]!.closest("p")!.textContent).toBe("fix-tests in billing");
  expect(screen.getByText("again").tagName).toBe("STRONG");
  screen.getByText("/unknown thing");
  screen.getByText("Use /fix-tests");
  expect(api.skill).not.toHaveBeenCalled();

  await user.click(chips[1]!);
  const open = within(await panel().findByRole("article", { name: "Skill: fix-tests" }));
  expect((await open.findByText("all")).tagName).toBe("STRONG");
  open.getByText("Does fix-tests.");
  expect(panel().getByRole("tab", { selected: true }).textContent).toBe("fix-tests");
  await user.click(chips[0]!);
  expect(panel().getAllByRole("tab")).toHaveLength(1);
});

it("edits a skill beside the chat, and follows it to a new name", async () => {
  const { api, user } = openSent("/fix-tests", [], [skill(1, "fix-tests")]);
  await user.click(await screen.findByRole("button", { name: "fix-tests" }));
  await user.click(await panel().findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit skill" }));
  const text = await form.findByRole("textbox", { name: "Instructions" });
  await user.type(text, " Then lint.");
  await user.click(form.getByRole("button", { name: "Save changes" }));
  await panel().findByText("Steps for fix-tests. Then lint.");

  await user.click(panel().getByRole("button", { name: "Edit" }));
  const again = within(screen.getByRole("dialog", { name: "Edit skill" }));
  const name = await again.findByRole("textbox", { name: "Name" });
  await user.clear(name);
  await user.type(name, "mend");
  await user.click(again.getByRole("button", { name: "Save changes" }));
  await panel().findByRole("article", { name: "Skill: mend" });
  expect(panel().getByRole("tab").textContent).toBe("mend");
  expect(api.saveSkill).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: id(1), version: 2 }),
  );
  // No skill has the old name any more.
  expect(sent("skill")).toEqual([]);
});

it("says what the app's own skill does", async () => {
  const { user } = openSent("/create-skill for releases", [], []);
  await user.click(await screen.findByRole("button", { name: "create-skill" }));
  await panel().findByText(/the agent writes a skill for it/);
  expect(panel().queryByRole("button", { name: "Edit" })).toBeNull();
});

it("says when a skill cannot be read, and reads it again", async () => {
  const { api, user } = openSent("/fix-tests", [], [skill(1, "fix-tests")]);
  api.skill.mockRejectedValueOnce(new Error("The service is away."));
  await user.click(await screen.findByRole("button", { name: "fix-tests" }));
  await panel().findByText("The service is away.");
  await user.click(panel().getByRole("button", { name: "Try again" }));
  await panel().findByText("Steps for fix-tests.");
});

it("says when a skill left open is gone", async () => {
  sessionStorage.setItem("agent-factory.changes-panel:" + id(9), "open");
  sessionStorage.setItem(
    "agent-factory.panel-tabs:" + id(9),
    JSON.stringify({ tabs: [{ id: "skill:gone", tool: "skill" }], active: "skill:gone" }),
  );
  openSent("Hello", [], []);
  await screen.findByText("You no longer have a skill with this name.");
});

it("shows sent files and plugins as chips, and code as written", async () => {
  openSent(
    'Read @"src/__tests__/a.ts"',
    ['Ask @Jira about @"src/__tests__/b.ts" and `@"src/c.ts"`'],
    [],
  );
  await screen.findByText("a.ts");
  await waitFor(() => expect(sent("file")).toEqual(["a.ts", "b.ts"]));
  expect(sent("jira")).toEqual(["Jira"]);
  expect(screen.getByText('@"src/c.ts"').tagName).toBe("CODE");
});

it("leaves the name as text where no skill can open", async () => {
  const { skills } = service(skill(1, "fix-tests"));
  const items = buildTimeline([
    { seq: 1, taskId: id(9), type: "user.message", payload: { text: "/fix-tests" }, createdAt: at },
  ]);
  renderPage(<Timeline items={items} live={false} />, { client: { skills } });
  await screen.findByText("/fix-tests");
  expect(skills).not.toHaveBeenCalled();
});

let seq = 0;
const happened = (type: EventDto["type"], payload: EventDto["payload"]): EventDto => ({
  seq: ++seq,
  taskId: id(9),
  type,
  payload,
  createdAt: at,
});
const call = (tool: string, toolCallId: string, summary: string, more?: object) => [
  happened("agent.tool", { messageId: "m", tool, toolCallId, summary, phase: "started" }),
  happened("agent.tool", {
    messageId: "m",
    tool,
    toolCallId,
    summary,
    phase: "finished",
    isError: false,
    ...more,
  }),
];
const answered = () =>
  happened("task.completed", {
    messageId: "m",
    turn: 1,
    summary: "Done.",
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
    timing: { totalMs: 4000, firstTokenMs: null, firstReadMs: null, firstAnswerMs: null },
  });

it("says once which skills a reply used, above its work, and opens them", async () => {
  const events = [
    happened("user.message", { text: "Mend the tests" }),
    ...call("read_file", "a", "a.ts"),
    ...call("use_skill", "b", "fix-tests"),
    ...call("read_file", "c", "b.ts"),
    // The turn started again after a command.
    ...call("use_skill", "d", "fix-tests"),
    ...call("use_skill", "e", "review"),
    ...call("use_skill", "f", "gone", { isError: true }),
  ];
  const kinds = (list: EventDto[], live: boolean) =>
    threadEntries(buildTimeline(list), live).entries.map(({ kind }) => kind);
  expect(kinds(events, true).filter((kind) => kind === "skill")).toHaveLength(1);
  const items = buildTimeline([...events, answered()]);
  expect(threadEntries(items, false).entries.map(({ kind }) => kind)).toEqual([
    "user",
    "skill",
    "chatWork",
    "message",
  ]);

  const open = vi.fn();
  const { skills } = service();
  renderPage(
    <OpenSkill value={open}>
      <Timeline items={items} live={false} />
    </OpenSkill>,
    { client: { skills } },
  );
  const line = (await screen.findByRole("button", { name: "fix-tests" })).closest("p")!;
  expect(line.textContent).toBe("Used skills: fix-tests, review");
  await userEvent.setup().click(screen.getByRole("button", { name: "review" }));
  expect(open).toHaveBeenCalledWith("review");
});

it("names a used skill in plain text where it cannot open", async () => {
  const items = buildTimeline([
    happened("user.message", { text: "Mend the tests" }),
    ...call("use_skill", "a", "fix-tests"),
    answered(),
  ]);
  renderPage(<Timeline items={items} live={false} />, { client: {} });
  await screen.findByText("Used skill: fix-tests");
  expect(screen.queryByRole("button", { name: "fix-tests" })).toBeNull();
});
