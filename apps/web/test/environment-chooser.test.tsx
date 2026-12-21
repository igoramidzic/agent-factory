// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { ChooseEnvironmentRepos } from "../src/components/environment-chooser";
import { Dialog, DialogContent } from "../src/components/ui/dialog";
import type { SelectedRepo } from "../src/lib/drafts";
import { renderPage } from "./render";

const repos = ["team/api", "team/ui", "ops/tools", "ops/data", "ops/sdk", "/private/fixture"].map(
  (slug) => ({
    name: slug.split("/").pop()!,
    slug,
    description: "",
    aliases: [],
  }),
);
const catalog = {
  chatGitLabDiscovery: false,
  tlas: [{ key: "DEV", name: "Development", description: "", repos }],
};
const api = { slug: "team/api", ref: { tla: "DEV", repo: "api" } };
function setup(initial: SelectedRepo[] = [], busy = false) {
  const onStart = vi.fn();
  const onManual = vi.fn<(repos: SelectedRepo[]) => void>();
  const onCancel = vi.fn();
  renderPage(
    <Dialog open>
      <DialogContent>
        <ChooseEnvironmentRepos
          catalog={catalog}
          initial={initial}
          busy={busy}
          onStart={onStart}
          onManual={onManual}
          onCancel={onCancel}
        />
      </DialogContent>
    </Dialog>,
    { client: { listTasks: async () => ({ tasks: [] }) } },
  );
  return { user: userEvent.setup(), onStart, onManual, onCancel };
}

const checkbox = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

it.for([false, true])(
  "allows read-only GitLab selection only when read-only chats are on (%s)",
  async (enabled) => {
    const onStart = vi.fn();
    renderPage(
      <Dialog open>
        <DialogContent>
          <ChooseEnvironmentRepos
            catalog={{
              ...catalog,
              chatGitLabDiscovery: true,
              unisolatedCommands: true,
              readOnlyChats: enabled || undefined,
            }}
            initial={[]}
            busy={false}
            onStart={onStart}
            onManual={vi.fn()}
            onCancel={vi.fn()}
          />
        </DialogContent>
      </Dialog>,
      {
        client: {
          listTasks: async () => ({ tasks: [] }),
          gitlabStatus: async () => ({
            url: "https://gitlab.example",
            hasToken: true,
            account: null,
            token: null,
            problem: null,
            warnings: [],
            repos: [],
            catalogPath: null,
            projects: ["library", "empty"].map((name) => ({
              slug: "other/" + name,
              description: "",
              url: "https://gitlab.example/other/" + name,
              defaultBranch: name === "empty" ? null : "main",
              role: "reporter" as const,
              archived: false,
              canPush: false,
              state: "available" as const,
            })),
          }),
        },
      },
    );
    await screen.findByRole("checkbox", { name: "other/library" });
    expect(checkbox("other/library").disabled).toBe(!enabled);
    expect(checkbox("other/empty").disabled).toBe(true);
    if (enabled) {
      const user = userEvent.setup();
      await user.click(checkbox("other/library"));
      await user.click(button("Get started"));
      expect(onStart).toHaveBeenCalledWith([expect.objectContaining({ slug: "other/library" })]);
    }
  },
);

it("keeps choices while searching and filtering by owner, then starts in selection order", async () => {
  const { user, onStart } = setup();
  screen.getByRole("dialog", { name: "Create an environment" });
  expect(button("Get started").disabled).toBe(true);
  expect(checkbox("DEV/fixture").checked).toBe(false);
  const search = screen.getByRole("searchbox", { name: "Search repositories" });
  await user.type(search, "api{ArrowDown}");
  expect(document.activeElement).toBe(checkbox("team/api"));
  await user.keyboard(" ");
  await user.clear(search);
  await user.click(screen.getByRole("combobox", { name: "Account or team" }));
  await user.click(await screen.findByRole("option", { name: "ops" }));
  expect(screen.queryByRole("checkbox", { name: "team/api" })).toBeNull();
  await user.click(checkbox("ops/tools"));
  await user.click(screen.getByRole("combobox", { name: "Account or team" }));
  await user.click(await screen.findByRole("option", { name: "All accounts and teams" }));
  await user.click(screen.getByRole("combobox", { name: "Show repositories" }));
  await user.click(await screen.findByRole("option", { name: "Selected" }));
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  expect(checkbox("team/api").checked).toBe(true);
  screen.getByText("2 of 5 selected");
  await user.click(button("Get started"));
  expect(onStart).toHaveBeenCalledWith([
    api,
    { slug: "ops/tools", ref: { tla: "DEV", repo: "tools" } },
  ]);
});

it("limits selection, preserves manual choices, and never auto-starts on cancel", async () => {
  const { user, onStart, onCancel, onManual } = setup([api]);
  for (const name of ["team/ui", "ops/tools", "ops/data", "ops/sdk"])
    await user.click(checkbox(name));
  expect(checkbox("DEV/fixture").disabled).toBe(true);
  await user.click(checkbox("ops/tools"));
  expect(checkbox("DEV/fixture").disabled).toBe(false);
  await user.click(button("Manual setup"));
  expect(onManual.mock.calls[0]![0].map((repo: SelectedRepo) => repo.slug)).toEqual([
    "team/api",
    "team/ui",
    "ops/data",
    "ops/sdk",
  ]);
  await user.click(button("Cancel"));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onStart).not.toHaveBeenCalled();
});

it("prevents duplicate starts and edits while setup is busy", () => {
  setup([api], true);
  for (const name of ["Get started", "Cancel", "Manual setup"])
    expect(button(name).disabled).toBe(true);
  expect(checkbox("team/api").disabled).toBe(true);
});
