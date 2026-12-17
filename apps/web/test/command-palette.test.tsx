import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { CommandPalette } from "../src/components/command-palette";

const state = vi.hoisted(() => ({ search: "", signOut: null as (() => void) | null }));
vi.mock("../src/lib/session", () => ({ useSession: () => state }));
vi.mock("../src/hooks/use-tasks", () => ({ useRecentTasks: () => [] }));
vi.mock("cmdk", async (original) => ({
  ...(await original<object>()),
  useCommandState: (select: (value: typeof state) => string) => select(state),
}));
// Render the dialog inline so the server renderer sees the command list.
vi.mock("../src/components/ui/dialog", async (original) => ({
  ...(await original<object>()),
  DialogContent: ({ children }: { children: ReactNode }) => children,
}));

function palette(path: string, search = "", signOut: (() => void) | null = null) {
  state.search = search;
  state.signOut = signOut;
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}>
      <CommandPalette onTour={vi.fn()} disabled={false} />
    </MemoryRouter>,
  );
}

it.each(["/tasks", "/tasks/123", "/containers"])("offers the palette on %s", (path) => {
  const html = palette(path);
  expect(html).toContain('aria-label="Search tasks and commands"');
  expect(html).toContain('aria-keyshortcuts="Meta+K Control+K"');
  expect(html).toMatch(/Go to tasks.*Go to containers.*Change theme/);
  expect(html).toContain("Restart onboarding");
  expect(html).not.toContain("Log out");
});

it("restores the toolbar search from a filtered task list link", () => {
  const html = palette("/tasks?filter=active&q=export+orders&scope=mine");
  expect(html).toContain("export orders");
  expect(html).toContain('aria-label="Clear task search for export orders"');
  expect(palette("/containers?q=export+orders")).not.toContain("export orders");
});

it("matches commands and aliases while keeping full task search available", () => {
  const html = palette("/tasks", "Theme");
  expect(html).toContain("Change theme");
  expect(html).not.toContain("Restart onboarding");
  expect(html).toContain("Search all tasks for “Theme”");
  expect(palette("/containers", "tour")).toContain("Restart onboarding");
  expect(palette("/tasks", "sign out", vi.fn())).toContain("Log out");
  expect(palette("/tasks", "git", vi.fn())).not.toContain("Log out");
});
