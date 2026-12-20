// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps } from "react";
import { useLocation } from "react-router";
import { expect, it, vi } from "vitest";
import { CommandPalette } from "../src/components/command-palette";
import { AppThemes } from "../src/components/themes";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

function Location() {
  const { pathname, search } = useLocation();
  return (
    <output>
      {pathname}
      {search}
    </output>
  );
}

function Palette(props: Omit<ComponentProps<typeof CommandPalette>, "open" | "onOpenChange">) {
  const [open, setOpen] = useState(false);
  return <CommandPalette open={open} onOpenChange={setOpen} {...props} />;
}

function setup(route = "/tasks", signOut: null | (() => void) = null, jiraDemo = false) {
  const onTour = vi.fn();
  const onConnect = vi.fn();
  const onChangelog = vi.fn();
  renderPage(
    <AppThemes>
      <input aria-label="Draft" />
      <Palette onConnect={onConnect} disabled={false} onTour={onTour} onChangelog={onChangelog} />
      <Location />
    </AppThemes>,
    {
      path: "*",
      route,
      session: { signOut, jiraDemo },
      client: { listTasks: async () => ({ tasks: [taskDetail({ title: "Update git hooks" })] }) },
    },
  );
  return { user: userEvent.setup(), onTour, onConnect, onChangelog };
}

it.each(["/tasks", "/tasks/123", "/containers"])(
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
    expect(screen.getByRole("option", { name: "Go to boxes" })).toBeDefined();
    expect(screen.getByRole("option", { name: /Change theme/ })).toBeDefined();
    expect(screen.queryByRole("option", { name: "Log out" })).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(draft));
    expect(
      screen
        .getByRole("button", { name: "Search tasks and commands" })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("Meta+K Control+K");
  },
);

it("starts a fresh chat from a legacy project link without offering project actions", async () => {
  const { user } = setup("/tasks?project=launch");
  await user.keyboard("{Control>}k{/Control}");
  const start = await screen.findByRole("option", { name: "New chat" });
  expect(screen.queryByRole("option", { name: /project/i })).toBeNull();
  await user.click(start);
  await screen.findByText("/tasks");
});

it("keeps unrelated commands out of search and opens the selected task", async () => {
  const signOut = vi.fn();
  const { user } = setup("/containers?q=ignored", signOut);
  const trigger = screen.getByRole("button", { name: "Search tasks and commands" });
  expect(trigger.textContent).not.toContain("ignored");
  await user.click(trigger);
  await user.keyboard("git");
  await screen.findByRole("option", { name: /Update git hooks/ });
  expect(screen.queryByRole("option", { name: "Log out" })).toBeNull();
  await user.keyboard("{Enter}");
  await screen.findByText("/tasks/task-id");
  expect(signOut).not.toHaveBeenCalled();
});

it("preserves unrelated filters when replacing or clearing a task search", async () => {
  const { user } = setup("/tasks?scope=mine&q=export+orders");
  const trigger = screen.getByRole("button", { name: "Search tasks and commands" });
  expect(trigger.textContent).toContain("export orders");
  await user.click(trigger);
  await user.keyboard("old issues{Enter}");
  await screen.findByText("/tasks?scope=mine&q=old+issues");
  await user.click(screen.getByRole("button", { name: "Clear task search for old issues" }));
  expect(screen.getByText("/tasks?scope=mine")).toBeDefined();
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

it("offers onboarding and sign-out by alias, invoking only the chosen action", async () => {
  const signOut = vi.fn();
  const { user, onTour } = setup("/tasks", signOut);
  await user.keyboard("{Control>}k{/Control}tour{Enter}");
  expect(onTour).toHaveBeenCalledOnce();
  expect(signOut).not.toHaveBeenCalled();
  await user.keyboard("{Control>}k{/Control}sign out{Enter}");
  expect(signOut).toHaveBeenCalledOnce();
});

it.each(["connect an agent", "antigravity", "agy", "mcp"])(
  "finds the agent setup with %s",
  async (term) => {
    const { user, onConnect } = setup();
    const draft = screen.getByLabelText("Draft");
    await user.click(draft);
    await user.keyboard("{Control>}k{/Control}" + term);
    await screen.findByRole("option", { name: "Connect an agent" });
    await user.keyboard("{Enter}");
    expect(onConnect).toHaveBeenCalledWith(draft);
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
  },
);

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
  ["home", "New chat", "/tasks"],
  ["containers", "Go to boxes", "/containers"],
  ["jira", "Go to Jira", "/jira"],
])("finds %s from the palette", async (term, label, path) => {
  const { user } = setup("/tasks/123", null, true);
  await user.click(screen.getByRole("button", { name: "Search tasks and commands" }));
  await user.keyboard(term);
  await user.click(await screen.findByRole("option", { name: label }));
  await screen.findByText(path);
});
