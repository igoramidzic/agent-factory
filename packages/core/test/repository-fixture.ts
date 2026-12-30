/** What the tests of a turn share: a chat with a repository, others beside it, and what it may do. */

import { vi } from "vitest";
import { ScriptedModel } from "../src/testing";
import type { ConversationOptions, Place, PlaceDrafts } from "../src/agent/loop";
import { repositoryTools } from "../src/agent/repository";
import type { RepositorySnapshot } from "../src/ports/repository";
import type { ExecutionResult, RepositoryToolActivity } from "../src/api-contract";

export const sha = "a".repeat(40);
export const revision = { provider: "github" as const, ref: "main", sha };

export const work = (more: Partial<PlaceDrafts> = {}): PlaceDrafts => ({
  editable: true,
  recovery: false,
  diff: async () => [],
  ...more,
});

/** What lets a turn edit files and run commands. */
export const changing = { execution: { turn: 1, enabled: true, receipts: [] }, drafts: work() };

/** A chat with a repository of these files, and what the requester was shown. */
export function fixture(files: Record<string, string> = { "src/a.ts": "first\nsecond\nthird\n" }) {
  const entries = Object.keys(files).map((path, i) => ({
    path,
    id: (i + 1).toString(16).padStart(40, "0"),
    mode: path === "link" ? "120000" : path === "module" ? "160000" : "100644",
  }));
  const blob = vi.fn(async (id: string) =>
    Buffer.from(files[entries.find((e) => e.id === id)!.path]!),
  );
  const tree = vi.fn(async () => ({ entries, truncated: false }));
  const snapshot: RepositorySnapshot = { revision, tree, blob };
  const events: RepositoryToolActivity[] = [];
  const authorize = vi.fn(async () => {});
  const input: ConversationOptions = {
    history: null,
    prompt: "Explain auth",
    model: new ScriptedModel(() => []).languageModel("chat"),
    onText: async () => {},
    signal: new AbortController().signal,
    onActivity: async (event) => {
      events.push(event);
    },
    repository: {
      open: async () => snapshot,
      authorize,
      resolve: async (ref) => ({ ...revision, ref, sha: "b".repeat(40) }),
    },
  };
  return { input, events, blob, tree, authorize };
}

/** The tools that read the chat's repositories, to call without a model. */
export async function open(input: ConversationOptions) {
  const { tools, ...repo } = await repositoryTools(input, () => {});
  return {
    ...repo,
    run(name: string, args: unknown) {
      const t = tools.find((t) => t.name === name)!;
      return t.run(t.schema.parse(args), "call");
    },
  };
}

export const secondSha = "d".repeat(40);
export function contextSource(name = "DEV/shared", hash = secondSha) {
  const secondary = fixture({
    "src/a.ts": "secondary first\nsecondary second\n",
    "only.ts": "also secondary",
  });
  const access = secondary.input.repository!;
  const repository = {
    ...access,
    open: async () => ({ ...(await access.open()), revision: { ...revision, sha: hash } }),
  };
  return { ...secondary, source: { name, repository } };
}

/** The chat's repository as DEV/app, with others in their folders beside it. */
export function beside(
  input: ConversationOptions,
  ...others: Pick<Place, "name" | "repository" | "drafts">[]
): ConversationOptions {
  const { repository, drafts } = input;
  const all = [{ name: "DEV/app", repository: repository!, ...(drafts && { drafts }) }, ...others];
  const places = all.map((place) => ({
    id: place.name,
    folder: place.name.split("/").at(-1)!,
    ...place,
  }));
  return { ...input, repositoryName: "DEV/app", places };
}

/** A chat without a repository that can look for one, among six. */
export function explorer() {
  const { input, events, authorize } = fixture({
    "index.ts": "const answer = 42;",
    ".env": "secret",
  });
  const access = vi.fn(() => input.repository!);
  const projects = Array.from({ length: 6 }, (_, i) => ({
    provider: "github" as const,
    slug: "team/app" + i,
    readOnly: i === 1,
    description: i === 0 ? "Bearer neverexpose1234567" : "app",
  }));
  const search = vi.fn(async () => ({ repositories: projects, more: true }));
  const general: ConversationOptions = {
    ...input,
    repository: undefined,
    canSelectTarget: true,
    discovery: { search, access },
    intent: "ask",
  };
  return { general, authorize, events, search, access, projects };
}

/** A turn that may edit files and run commands. */
export function editable(model: ScriptedModel, prompt = "Add a helper to src/a.ts") {
  const { input } = fixture();
  return {
    ...input,
    prompt,
    ...changing,
    model: model.languageModel("chat"),
  };
}

export const helper = {
  tool: "edit_files",
  input: {
    edits: [{ action: "create", path: "src/b.ts", old_text: null, new_text: "export {};\n" }],
  },
};

/** A command that a turn waits for, and what came of it. */
export const checkCommand = { command: "pnpm test", cwd: ".", timeoutSeconds: 30 };
export const passed: ExecutionResult = {
  exitCode: 0,
  durationMs: 100,
  timing: {},
  stdout: "1 passed",
  stderr: "",
  warm: true,
  truncated: false,
};

/** The question whether the requester's own words ask to publish, when it was asked. */
export const publishCheck = (model: ScriptedModel) =>
  model.requests.find((r) => r.system.includes("Return exactly PUBLISH"));
