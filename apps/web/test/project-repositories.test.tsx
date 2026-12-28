// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { CatalogResponse } from "@af/core/api-contract";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { ProjectRepositories } from "../src/components/project-repositories";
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
const catalog: CatalogResponse = {
  chatGitLabDiscovery: false,
  tlas: [{ key: "DEV", name: "Development", description: "", repos }],
};
const choice = (slug: string) => ({
  slug,
  ref: { tla: "DEV", repo: slug.split("/").pop()! },
});

/** The dialog to choose repositories in, open. */
async function manage(
  initial: SelectedRepo[] = [],
  extra: Partial<CatalogResponse> = {},
  client: Partial<AgentFactoryClient> = {},
) {
  const change = vi.fn<(choices: SelectedRepo[]) => void>();
  function Page() {
    const [choices, setChoices] = useState(initial);
    const [target, setTarget] = useState(0);
    return (
      <ProjectRepositories
        catalog={{ ...catalog, ...extra }}
        choices={choices}
        change={(next) => {
          change(next);
          setChoices(next);
        }}
        target={target}
        setTarget={setTarget}
        disabled={false}
      />
    );
  }
  renderPage(<Page />, { client: { listTasks: async () => ({ tasks: [] }), ...client } });
  const user = userEvent.setup();
  const trigger = screen.getByRole("button", { name: "Manage" });
  await user.click(trigger);
  await screen.findByRole("dialog", { name: "Manage repositories" });
  return { user, change };
}

const checkbox = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

it.for([false, true])(
  "allows read-only GitLab selection only when read-only chats are on (%s)",
  async (enabled) => {
    const { user, change } = await manage(
      [],
      {
        chatGitLabDiscovery: true,
        unisolatedCommands: true,
        ...(enabled && { readOnlyChats: true }),
      },
      {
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
    );
    await screen.findByRole("checkbox", { name: "other/library" });
    expect(checkbox("other/library").disabled).toBe(!enabled);
    expect(checkbox("other/empty").disabled).toBe(true);
    if (enabled) {
      await user.click(checkbox("other/library"));
      await user.click(button("Save"));
      expect(change).toHaveBeenCalledWith([expect.objectContaining({ slug: "other/library" })]);
    }
  },
);

it("leads to the plugin when GitLab is not connected, without calling that a problem", async () => {
  await manage(
    [],
    { chatGitLabDiscovery: true },
    {
      gitlabStatus: async () => ({
        url: "https://gitlab.example",
        hasToken: false,
        account: null,
        token: null,
        problem: null,
        warnings: [],
        repos: [],
        catalogPath: null,
        projects: [],
        connectable: true,
      }),
    },
  );
  const link = await screen.findByRole("link", { name: /Connect GitLab/ });
  expect(link.getAttribute("href")).toBe("/settings/plugins");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps choices while searching and filtering by owner, and saves them in selection order", async () => {
  const { user, change } = await manage();
  expect(checkbox("DEV/fixture").checked).toBe(false);
  screen.getByText("None selected");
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
  expect(change).not.toHaveBeenCalled();
  await user.click(button("Save"));
  expect(change).toHaveBeenCalledWith([choice("team/api"), choice("ops/tools")]);
});

it("stops at five, and Cancel leaves the project's repositories alone", async () => {
  const { user, change } = await manage([choice("team/api")]);
  for (const name of ["team/ui", "ops/tools", "ops/data", "ops/sdk"])
    await user.click(checkbox(name));
  expect(checkbox("DEV/fixture").disabled).toBe(true);
  await user.click(checkbox("ops/tools"));
  expect(checkbox("DEV/fixture").disabled).toBe(false);
  await user.click(button("Cancel"));
  expect(change).not.toHaveBeenCalled();
  const list = within(screen.getByRole("region", { name: "Repositories" }));
  expect(list.getAllByRole("listitem")).toHaveLength(1);
});

it("lists a saved repository that nothing offers any more, so it can be taken out", async () => {
  const { user, change } = await manage([choice("team/api"), { slug: "gone/legacy" }]);
  expect(checkbox("gone/legacy").checked).toBe(true);
  await user.click(checkbox("gone/legacy"));
  await user.click(button("Save"));
  expect(change).toHaveBeenCalledWith([choice("team/api")]);
});
