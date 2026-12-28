// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { TaskDetailDto } from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { BranchPicker } from "../src/components/branch-picker";
import { ComposerDock } from "../src/components/composer-dock";
import { TaskComposer } from "../src/components/task-composer";
import { draftKey, readDraft } from "../src/lib/drafts";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const ledger = { tla: "FIN", repo: "ledger" };
const web = { tla: "FIN", repo: "web" };
const catalog = {
  projects: true as const,
  branches: true as const,
  workspaceEnvironments: true,
  chatWorkspace: true,
  conversationsAvailable: true,
  chatModes: true,
  editingAvailable: true,
  tlas: [
    {
      key: "FIN",
      name: "Finance",
      description: "",
      repos: [
        { name: "ledger", defaultBranch: "main" },
        // Only the code host knows what its default branch is called.
        { name: "web" },
      ].map((repo) => ({ ...repo, slug: "team/" + repo.name, description: "", aliases: [] })),
    },
  ],
};
/** More branches than are listed at first. */
const listBranches = () =>
  vi.fn<AgentFactoryClient["repositoryBranches"]>(async ({ repo, search = "" }) => {
    const main = repo === "web" ? "trunk" : "main";
    const all = [main, "feature/export", "release/2027"].filter((name) => name.includes(search));
    return { default: main, branches: search ? all : all.slice(0, 2), more: !search };
  });

const trigger = (name: string | RegExp) => screen.findByRole("button", { name });
const option = (name: RegExp) => screen.findByRole("option", { name });

function start(repositories = [ledger]) {
  const project = {
    id: crypto.randomUUID(),
    version: 1,
    name: "Books",
    profile: "node" as const,
    repositories,
  };
  localStorage.setItem(
    draftKey("", "me"),
    JSON.stringify({ text: "", repo: null, project: project.id }),
  );
  const client = {
    catalog: vi.fn(async () => catalog),
    projects: async () => [project],
    repositoryBranches: listBranches(),
    repositoryFiles: vi.fn(async () => ({ paths: ["src/a.ts"], truncated: false })),
    createConversation: vi.fn<AgentFactoryClient["createConversation"]>(async () =>
      taskDetail({ id: "chat", workflow: "conversation" }),
    ),
  };
  renderPage(
    <ComposerDock>
      <Routes>
        <Route path="/" element={<TaskComposer />} />
        <Route path="/c/:id" element={<h1>Started</h1>} />
      </Routes>
    </ComposerDock>,
    { path: "*", client },
  );
  return { client, user: userEvent.setup() };
}

it("starts a new chat from the branch that was searched for", async () => {
  const { client, user } = start();
  const button = await trigger("Branch, main");
  // The catalog said so: the code host is asked once someone looks.
  expect(client.repositoryBranches).not.toHaveBeenCalled();
  await user.click(button);
  expect((await option(/main/)).getAttribute("aria-checked")).toBe("true");
  screen.getByText("Search to find more branches.");
  expect(screen.queryByRole("option", { name: /release/ })).toBeNull();
  await user.keyboard("rel");
  await user.click(await option(/release/));
  await trigger("Branch, release/2027");
  expect(client.repositoryBranches).toHaveBeenLastCalledWith({ ...ledger, search: "rel" });
  expect(readDraft(draftKey("", "me")).repo).toMatchObject({ branch: "release/2027" });

  await user.type(screen.getByLabelText("Message"), "Fix @src");
  await option(/a.ts/);
  expect(client.repositoryFiles).toHaveBeenCalledWith({ ...ledger, baseBranch: "release/2027" });
  await user.keyboard("{Escape}{Enter}");
  await screen.findByRole("heading", { name: "Started" });
  expect(client.createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ ...ledger, baseBranch: "release/2027" }),
  );
});

it("keeps the branches of several repositories behind one button", async () => {
  const { client, user } = start([ledger, web]);
  const button = await trigger(/^Branches, /);
  expect(button.textContent).toBe("main+1");
  await user.click(button);
  const row = await trigger(/FIN\/web\s*trunk/);
  await user.click(row);
  await user.click(await option(/feature\/export/));
  // Back at the list, for the next one.
  await waitFor(() => expect(document.activeElement?.textContent).toContain("feature/export"));
  await trigger(/FIN\/ledger\s*main/);
  await user.keyboard("{Escape}");
  await trigger("Branches, FIN/ledger: main, FIN/web: feature/export");
  await user.type(screen.getByLabelText("Message"), "Fix it{Enter}");
  await screen.findByRole("heading", { name: "Started" });
  const sent = client.createConversation.mock.calls[0]![0];
  expect(sent).toMatchObject({
    ...ledger,
    contextRepos: [{ ...web, baseBranch: "feature/export" }],
  });
  expect(sent).not.toHaveProperty("baseBranch");
});

it("does not give a repository the default branch of the one before it", async () => {
  const user = userEvent.setup();
  function Page() {
    const [ref, setRef] = useState(web);
    return (
      <>
        <BranchPicker repositories={[{ ref, branch: undefined }]} onChoose={() => {}} />
        <button onClick={() => setRef(ledger)}>Change the repository</button>
      </>
    );
  }
  renderPage(<Page />, {
    client: {
      repositoryBranches: async ({ repo }) =>
        repo === "web"
          ? { default: "trunk", branches: ["trunk"], more: false }
          : new Promise<never>(() => {}),
    },
  });
  await trigger("Branch, trunk");
  await user.click(screen.getByRole("button", { name: "Change the repository" }));
  await trigger("Branch, Default branch");
});

it("says so when the branches cannot be listed, and tries again", async () => {
  const { client, user } = start();
  client.repositoryBranches.mockRejectedValueOnce(new ApiError(409, "conflict", "No"));
  await user.click(await trigger("Branch, main"));
  await screen.findByText("Could not load branches.");
  await user.click(await trigger("Retry"));
  await option(/feature\/export/);
});

type Branches = NonNullable<NonNullable<TaskDetailDto["chat"]>["branches"]>;
function existing(branches: Branches, status: "completed" | "running" = "completed") {
  vi.stubGlobal("scrollTo", vi.fn());
  const chat = (branches: Branches, scopeVersion: number) => ({
    intent: "edit" as const,
    execute: false,
    edit: true,
    images: false,
    repositories: [ledger, web]
      .slice(0, branches.length)
      .map((ref) => ({ ...ref, slug: "team/" + ref.repo })),
    branches,
    scopeVersion,
  });
  const task = taskDetail({
    workflow: "conversation",
    status,
    ...ledger,
    chat: chat(branches, 2),
  });
  const setChatRepositories = vi.fn<AgentFactoryClient["setChatRepositories"]>(
    async (_, { repositories }) => ({
      ...task,
      chat: chat(
        branches.map((one, i) => ({ ...one, name: repositories[i]!.baseBranch ?? one.name })),
        3,
      ),
    }),
  );
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: "/c/" + task.id,
    client: {
      getTask: async () => task,
      setChatRepositories,
      repositoryBranches: listBranches(),
      listEvents: async () => ({ events: [] }),
      async *streamEvents() {
        yield* [];
      },
      catalog: async () => catalog,
      listTasks: async () => ({ tasks: [] }),
    },
  });
  return { id: task.id, setChatRepositories, user: userEvent.setup() };
}

it("shows the branch of a chat and switches it", async () => {
  const { id, setChatRepositories, user } = existing([{ name: "main" }]);
  await user.click(await trigger("Branch, main"));
  await user.click(await option(/feature\/export/));
  await trigger("Branch, feature/export");
  expect(setChatRepositories).toHaveBeenCalledExactlyOnceWith(id, {
    version: 2,
    repositories: [{ ...ledger, baseBranch: "feature/export" }],
  });
});

it("keeps the branch and gives the reason when a switch is refused", async () => {
  const { setChatRepositories, user } = existing([{ name: "main" }]);
  setChatRepositories.mockRejectedValueOnce(new ApiError(409, "conflict", "It has work there."));
  await user.click(await trigger("Branch, main"));
  await user.click(await option(/feature\/export/));
  await screen.findByText("It has work there.");
  await trigger("Branch, main");
});

it("shows where a chat has work and switches only its other repositories", async () => {
  const { id, setChatRepositories, user } = existing([
    { name: "feature/export", fixed: true },
    { name: "trunk" },
  ]);
  await user.click(await trigger(/^Branches, /));
  const list = await screen.findByRole("dialog", { name: "Branches" });
  within(list).getByText("A repository this chat has work in stays on its branch.");
  expect(within(list).queryByRole("button", { name: /ledger/ })).toBeNull();
  await user.click(within(list).getByRole("button", { name: /web/ }));
  await user.click(await option(/feature\/export/));
  await waitFor(() =>
    expect(setChatRepositories).toHaveBeenCalledWith(id, {
      version: 2,
      repositories: [ledger, { ...web, baseBranch: "feature/export" }],
    }),
  );
});

it.each([
  ["completed", true, /has work on this branch/],
  ["running", undefined, /once the reply is finished/],
] as const)("only shows the branch of a %s chat, and why", async (status, fixed, reason) => {
  const { user } = existing([{ name: "main", ...(fixed && { fixed }) }], status);
  await user.click(await trigger("Branch, main"));
  await screen.findByText(reason);
  expect(screen.queryByRole("option")).toBeNull();
  expect(screen.queryByLabelText("Search branches")).toBeNull();
});
