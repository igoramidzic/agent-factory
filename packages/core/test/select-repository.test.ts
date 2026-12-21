import { expect, it, vi } from "vitest";
import { selectRepository, type RepositoryDiscovery } from "../src";
import { ScriptedModel } from "../src/testing";

const target = { provider: "github" as const, slug: "team/kualia-oss" };
const prompt = "Add a unit test to a file you think deserves it iin kualia-oss";
const choice = { tool: "select_repository", input: { name: "kualia-oss" } };
function directory(page: Awaited<ReturnType<RepositoryDiscovery["search"]>>) {
  return { search: vi.fn(async () => page), access: vi.fn(), select: vi.fn(async () => undefined) };
}
it("accepts an exact model selection independent of the words around it", async () => {
  const model = new ScriptedModel(() => [[choice]]);
  const repo = directory({ repositories: [target], more: false });
  await selectRepository(model.languageModel("test"), prompt, repo, new AbortController().signal);
  expect(repo.select).toHaveBeenCalledWith(target);
});
it.each([
  ["pay/api", "org/payments/api"],
  ["payments/api", "org/payments/api"],
  ["ORG/pay/api", "org/payments/api"],
])("accepts %s as a shortened path to %s", async (name, slug) => {
  const model = new ScriptedModel(() => [[{ ...choice, input: { name } }]]);
  const match = { ...target, slug };
  const repo = directory({
    repositories: [match, { ...target, slug: "org/payments/api-next" }],
    more: false,
  });
  await selectRepository(
    model.languageModel("test"),
    "In the " + name + " project, add a unit test",
    repo,
    new AbortController().signal,
  );
  expect(repo.select).toHaveBeenCalledExactlyOnceWith(match);
});
it.each([
  ["pay/api", ["org/payments/api", "org/payroll/api"]],
  ["ments/api", ["org/payments/api"]],
  ["pay/ap", ["org/payments/api"]],
  ["other/api", ["org/payments/api"]],
])("does not guess between or beyond shortened paths for %s", async (name, slugs) => {
  const model = new ScriptedModel(() => [[{ ...choice, input: { name } }]]);
  const repo = directory({ repositories: slugs.map((slug) => ({ ...target, slug })), more: false });
  await selectRepository(
    model.languageModel("test"),
    "Add a test in " + name,
    repo,
    new AbortController().signal,
  );
  expect(repo.select).not.toHaveBeenCalled();
});
it.each([
  { repositories: [target, { ...target, slug: "other/kualia-oss" }], more: false },
  { repositories: [target], more: true },
  { repositories: [target], more: false, warning: "partial" },
  { repositories: [{ ...target, readOnly: true }], more: false },
  { repositories: [{ ...target, slug: "org/kualia-oss-next" }], more: false },
])("keeps incomplete, ambiguous and forbidden selections read-only %#", async (page) => {
  const repo = directory(page);
  const model = new ScriptedModel(() => [[choice]]);
  await selectRepository(model.languageModel("test"), prompt, repo, new AbortController().signal);
  expect(repo.select).not.toHaveBeenCalled();
});
it.each([
  { reply: [{ text: "NONE" }] },
  { reply: [choice, choice] },
  { reply: [{ ...choice, input: { name: "other" } }] },
])("does not look up an absent, multiple or invented selection %#", async ({ reply }) => {
  const repo = directory({ repositories: [target], more: false });
  const model = new ScriptedModel(() => [reply]);
  await selectRepository(model.languageModel("test"), prompt, repo, new AbortController().signal);
  expect(repo.search).not.toHaveBeenCalled();
});
