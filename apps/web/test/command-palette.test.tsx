// @vitest-environment jsdom
import type { SearchChatsResponse } from "@af/core/api-contract";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps } from "react";
import { useLocation } from "react-router";
import { expect, it, vi } from "vitest";
import { CommandPalette } from "../src/components/command-palette";
import { AppThemes } from "../src/components/themes";
import { agentShape } from "../src/lib/agents";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

function Location() {
  const location = useLocation();
  const { pathname, search } = location;
  return (
    <>
      <output>
        {pathname}
        {search}
      </output>
      <output data-testid="state">{JSON.stringify(location.state)}</output>
    </>
  );
}

function Palette(props: Omit<ComponentProps<typeof CommandPalette>, "open" | "onOpenChange">) {
  const [open, setOpen] = useState(false);
  return <CommandPalette open={open} onOpenChange={setOpen} {...props} />;
}

function setup(route = "/", signOut: null | (() => void) = null, jiraDemo = false) {
  const onChangelog = vi.fn();
  renderPage(
    <AppThemes>
      <input aria-label="Draft" />
      <Palette onChangelog={onChangelog} />
      <Location />
    </AppThemes>,
    {
      path: "*",
      route,
      session: { signOut, jiraDemo },
      client: {
        listTasks: async () => ({ tasks: [taskDetail({ title: "Update git hooks" })] }),
        searchChats: async (search) => ({
          results: search === "git" ? [{ chat: taskDetail({ title: "Update git hooks" }) }] : [],
        }),
      },
    },
  );
  return { user: userEvent.setup(), onChangelog };
}

it.each(["/", "/c/123", "/projects"])(
  "opens from %s and returns focus on Escape",
  async (route) => {
    const { user } = setup(route);
    const draft = screen.getByLabelText("Draft");
    await user.click(draft);
    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("dialog", { name: "Command palette" });
    expect(screen.getByRole("option", { name: "New chat" })).toBeDefined();
    expect(screen.queryByRole("option", { name: "Task board" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Go to Jira" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Go to boxes" })).toBeNull();
    expect(screen.getByRole("option", { name: /Change theme/ })).toBeDefined();
    expect(screen.queryByRole("option", { name: "Log out" })).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(draft));
    expect(
      screen
        .getByRole("button", { name: "Search chats and commands" })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("Meta+K Control+K");
  },
);

it("starts a fresh chat from an old project link", async () => {
  const { user } = setup("/?project=launch");
  await user.keyboard("{Control>}k{/Control}");
  const start = await screen.findByRole("option", { name: "New chat" });
  await user.click(start);
  await screen.findByText("/");
});

it("keeps unrelated commands out of search and opens the selected task", async () => {
  const signOut = vi.fn();
  const { user } = setup("/projects?q=ignored", signOut);
  const trigger = screen.getByRole("button", { name: "Search chats and commands" });
  expect(trigger.textContent).not.toContain("ignored");
  await user.click(trigger);
  await user.keyboard("git");
  await screen.findByRole("option", { name: /Update git hooks/ });
  expect(screen.queryByRole("option", { name: "Log out" })).toBeNull();
  await user.keyboard("{Enter}");
  await screen.findByText("/c/task-id");
  expect(signOut).not.toHaveBeenCalled();
});

it("finds a chat that is older than the ones already loaded", async () => {
  const old = taskDetail({ id: "old", title: "Export orders as CSV" });
  const searchChats = vi.fn(async () => ({ results: [{ chat: old }] }));
  renderPage(
    <AppThemes>
      <Palette onChangelog={vi.fn()} />
      <Location />
    </AppThemes>,
    { path: "*", client: { listTasks: async () => ({ tasks: [] }), searchChats } },
  );
  const user = userEvent.setup();
  await user.keyboard("{Control>}k{/Control}export orders");
  await user.click(await screen.findByRole("option", { name: /Export orders as CSV/ }));
  await screen.findByText("/c/old");
  // One request once the typing pauses, not one for each letter.
  expect(searchChats).toHaveBeenCalledExactlyOnceWith("export orders");
});

/** The palette, with nothing loaded yet and this for the service to find. */
function searching(
  results: SearchChatsResponse["results"],
  client: Parameters<typeof renderPage>[1] = {},
) {
  renderPage(
    <AppThemes>
      <Palette onChangelog={vi.fn()} />
      <Location />
    </AppThemes>,
    {
      path: "*",
      client: {
        listTasks: async () => ({ tasks: [] }),
        searchChats: async () => ({ results }),
        ...client.client,
      },
    },
  );
  return userEvent.setup();
}
const marked = (option: HTMLElement) =>
  [...option.querySelectorAll("mark")].map((mark) => mark.textContent);

it("shows where a message has the words, marks them and opens the chat there", async () => {
  const user = searching([
    { chat: taskDetail({ id: "titled", title: "Trigram basics" }) },
    {
      chat: taskDetail({ id: "slow", title: "Slow report" }),
      match: { seq: 42, before: "…add a ", text: "trigram", after: " index to it" },
    },
  ]);
  await user.keyboard("{Control>}k{/Control}trigram");
  const found = await screen.findByRole("option", {
    name: /Slow report.*add a trigram index to it/,
  });
  expect(marked(found)).toEqual(["trigram"]);
  const [first, second] = screen.getAllByRole("option");
  expect(marked(first!)).toEqual(["Trigram"]);
  expect(second).toBe(found);
  await user.click(found);
  await screen.findByText("/c/slow");
  expect(JSON.parse(screen.getByTestId("state").textContent)).toEqual({
    found: { chatId: "slow", seq: 42, text: "trigram" },
  });
});

it("brings an archived chat back before it opens it", async () => {
  const archived = taskDetail({ id: "old", title: "Old plan", archivedAt: "2026-11-05T00:00:00Z" });
  let restored: () => void = () => undefined;
  const setArchived = vi.fn(async () => {
    await new Promise<void>((resolve) => (restored = resolve));
    return taskDetail({ id: "old", title: "Old plan" });
  });
  const user = searching([{ chat: archived }], { client: { setArchived } });
  await user.keyboard("{Control>}k{/Control}old plan");
  await user.click(await screen.findByRole("option", { name: /Old plan.*Archived/ }));
  expect(setArchived).toHaveBeenCalledExactlyOnceWith("old", false);
  // Its page would only lead away again until it is back.
  expect(screen.getByText("/")).toBeDefined();
  restored();
  await screen.findByText("/c/old");
});

it("says so when nothing matches", async () => {
  const { user } = setup();
  await user.keyboard("{Control>}k{/Control}old issues");
  await screen.findByText("No matches");
  expect(screen.queryAllByRole("option")).toEqual([]);
});

it("says so when the older chats could not be searched", async () => {
  const searchChats = async () => {
    throw new Error("The service is not there");
  };
  renderPage(
    <AppThemes>
      <Palette onChangelog={vi.fn()} />
    </AppThemes>,
    { path: "*", client: { listTasks: async () => ({ tasks: [] }), searchChats } },
  );
  await userEvent.setup().keyboard("{Control>}k{/Control}old issues");
  await screen.findByText("Older chats could not be searched");
  expect(screen.queryByText("No matches")).toBeNull();
});

it("allows backing out of a theme preview and saves only the selected theme", async () => {
  const { user } = setup();
  await user.keyboard("{Meta>}k{/Meta}");
  await user.keyboard("appearance{Enter}");
  const themes = await screen.findByRole("dialog", { name: "Change theme" });
  await user.keyboard("nord");
  await waitFor(() => expect(document.documentElement.classList.contains("nord")).toBe(true));
  await user.keyboard("{Escape}");
  expect(document.documentElement.classList.contains("nord")).toBe(false);
  expect(localStorage.getItem("theme")).toBeNull();
  expect(themes.getAttribute("data-state")).toBe("open");
  await user.click(screen.getByRole("option", { name: /Change theme/ }));
  await user.click(screen.getByRole("option", { name: "Nord" }));
  expect(localStorage.getItem("theme")).toBe("nord");
});

it("offers sign-out by alias", async () => {
  const signOut = vi.fn();
  const { user } = setup("/", signOut);
  await user.keyboard("{Control>}k{/Control}sign out{Enter}");
  expect(signOut).toHaveBeenCalledOnce();
});

it.each(["what's new", "changelog", "release notes"])(
  "finds the changelog with %s",
  async (term) => {
    const { user, onChangelog } = setup();
    await user.keyboard("{Control>}k{/Control}" + term);
    await screen.findByRole("option", { name: "What’s new" });
    await user.keyboard("{Enter}");
    expect(onChangelog).toHaveBeenCalledOnce();
  },
);

it.each([
  ["home", "New chat", "/"],
  ["jira", "Go to Jira", "/jira"],
  ["settings", "Manage plugins", "/settings/plugins"],
  ["memory", "Manage memory", "/settings/memory"],
  ["slash commands", "Manage skills", "/settings/skills"],
  ["environments", "Go to projects", "/projects"],
  ["documents", "Go to artifacts", "/artifacts"],
  ["general", "General settings", "/settings"],
])("finds %s from the palette", async (term, label, path) => {
  const { user } = setup("/c/123", null, true);
  await user.click(screen.getByRole("button", { name: "Search chats and commands" }));
  await user.keyboard(term);
  await user.click(await screen.findByRole("option", { name: label }));
  await screen.findByText(path);
});

it("opens general settings first when searching for settings", async () => {
  const { user } = setup("/c/123", null, true);
  await user.click(screen.getByRole("button", { name: "Search chats and commands" }));
  await user.keyboard("settings");
  await screen.findByRole("option", { name: "General settings" });
  await user.keyboard("{Enter}");
  await screen.findByText("/settings");
});

it("finds a sub-agent by name once something is typed, marked with its shape", async () => {
  const chat = taskDetail({ id: "chat", title: "How does sign-in work?" });
  const agent = taskDetail({
    id: "sub",
    title: "Sign-in token audit",
    status: "running",
    finishedAt: null,
    agent: { parentId: "chat", name: "Token audit", ordinal: 1 },
  });
  renderPage(
    <AppThemes>
      <Palette onChangelog={vi.fn()} />
      <Location />
    </AppThemes>,
    {
      path: "*",
      client: {
        listTasks: async () => ({ tasks: [chat], agents: [agent] }),
        searchChats: async () => ({ results: [{ chat: agent }, { chat }] }),
      },
    },
  );
  const user = userEvent.setup();
  await user.keyboard("{Control>}k{/Control}");
  // Recent chats are the person's own: what they started is not among them.
  await screen.findByRole("option", { name: /How does sign-in work\?/ });
  expect(screen.queryByRole("option", { name: /token audit/ })).toBeNull();

  await user.keyboard("sign-in");
  const found = await screen.findByRole("option", { name: /Sub-agent, .*Sign-in token audit/ });
  expect(found.querySelector("[data-slot=agent-shape]")?.getAttribute("data-shape")).toBe(
    agentShape("chat", 1),
  );
  const own = screen.getByRole("option", { name: /How does sign-in work\?/ });
  expect(own.querySelector("[data-slot=agent-shape]")).toBeNull();
  expect(own.textContent).not.toContain("Sub-agent");
  // It is read beside the chat that started it.
  await user.click(found);
  await screen.findByText("/c/chat?agent=sub");
});

it("highlights nothing until the user moves or searches", async () => {
  const { user } = setup();
  const highlighted = () => screen.queryByRole("option", { selected: true });
  await user.keyboard("{Control>}k{/Control}");
  const options = await screen.findAllByRole("option");
  await screen.findByRole("option", { name: /Update git hooks/ });
  expect(highlighted()).toBeNull();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("dialog", { name: "Command palette" })).toBeDefined();
  await user.keyboard("{ArrowDown}");
  expect(highlighted()).toBe(options[0]);
  await user.keyboard("theme");
  expect(highlighted()?.textContent).toMatch(/^Change theme/);
  await user.keyboard("{Backspace>5/}");
  expect(highlighted()).toBeNull();
  await user.keyboard("{ArrowUp}");
  expect(highlighted()).toBe(screen.getAllByRole("option").at(-1));
  await user.hover(screen.getByRole("option", { name: "Go to projects" }));
  expect(highlighted()?.textContent).toBe("Go to projects");
});

it("scrolls to the highlighted option when the arrow keys wrap around", async () => {
  const { user } = setup();
  await user.keyboard("{Control>}k{/Control}");
  await screen.findByRole("option", { name: /Update git hooks/ });
  const options = screen.getAllByRole("option");
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  const shown = () => scroll.mock.contexts.at(-1);
  await user.keyboard("{ArrowDown}");
  expect(shown()).toBe(options[0]);
  await user.keyboard("{ArrowUp}");
  expect(shown()).toBe(options.at(-1));
  await user.keyboard("{ArrowDown}");
  expect(shown()).toBe(options[0]);
  // The heading above the first option comes back into view with it.
  expect(scroll.mock.contexts.at(-2)).toBe(screen.getByText("Actions"));
  scroll.mockClear();
  await user.hover(options[2]!);
  expect(scroll).not.toHaveBeenCalled();
});
