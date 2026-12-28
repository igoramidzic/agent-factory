import { describe, expect, it } from "vitest";
import { readableGitLabProjects, ScmError } from "../src";

interface Known {
  path: string;
  download?: boolean;
  push?: boolean;
  archived?: boolean;
}

/** GitLab as one token sees it: projects by ID. What the token cannot see is not in its answer. */
function instance(projects: Record<string, Known>, answer?: (ids: string[]) => object | undefined) {
  const pages: string[][] = [];
  const options = {
    url: "https://gitlab.example.test",
    token: "glpat-personal",
    fetch: (async (input, init) => {
      const request = new Request(input, init);
      expect(new URL(request.url).pathname).toBe("/api/graphql");
      expect(request.headers.get("authorization")).toBe("Bearer glpat-personal");
      const { variables } = (await request.json()) as { variables: { ids: string[] } };
      const ids = variables.ids.map((id) => id.replace("gid://gitlab/Project/", ""));
      pages.push(ids);
      const nodes = ids.flatMap((id) => {
        const known = projects[id];
        if (!known) return [];
        const { path, download = true, push = false, archived = false } = known;
        return {
          id: "gid://gitlab/Project/" + id,
          fullPath: path,
          archived,
          userPermissions: { downloadCode: download, pushCode: push },
        };
      });
      return Response.json(answer?.(ids) ?? { data: { projects: { nodes } } });
    }) satisfies typeof fetch,
  };
  return { options, pages };
}

describe("which projects a token can read", () => {
  it("are those whose code it can download, as they are called now", async () => {
    const { options, pages } = instance({
      "1": { path: "pay/limits", push: true },
      "2": { path: "pay/moved/ledger" },
      "3": { path: "pay/issues-only", download: false },
      "4": { path: "pay/old", push: true, archived: true },
    });
    expect(await readableGitLabProjects(options, ["1", "2", "3", "4", "5"])).toEqual([
      { id: "1", path: "pay/limits", canPush: true },
      { id: "2", path: "pay/moved/ledger", canPush: false },
      { id: "4", path: "pay/old", canPush: false },
    ]);
    expect(pages).toHaveLength(1);
    expect(await readableGitLabProjects(options, [])).toEqual([]);
    expect(pages).toHaveLength(1);
  });

  it("stay within the groups of this deployment", async () => {
    const { options } = instance({
      "1": { path: "Pay/limits" },
      "2": { path: "payroll/app" },
      "3": { path: "other/pay/app" },
    });
    const found = await readableGitLabProjects({ ...options, groups: ["pay"] }, ["1", "2", "3"]);
    expect(found.map(({ path }) => path)).toEqual(["Pay/limits"]);
  });

  it("are asked for in pages, and all of them are needed", async () => {
    const ids = Array.from({ length: 950 }, (_, index) => String(index + 1));
    const projects = Object.fromEntries(ids.map((id) => [id, { path: "pay/app" + id }]));
    const { options, pages } = instance(projects);
    const found = await readableGitLabProjects(options, ids);
    expect(new Set(found.map(({ id }) => id))).toEqual(new Set(ids));
    expect(pages.map((page) => page.length).sort((a, b) => b - a)).toEqual([
      ...Array<number>(9).fill(100),
      50,
    ]);

    // An answer without one of the pages would look as if those were not for this person.
    for (const wrong of [
      { data: null },
      { data: { projects: null } },
      { data: { projects: { nodes: [] } }, errors: [{}] },
    ]) {
      const broken = instance(projects, (page) => (page.includes("150") ? wrong : undefined));
      await expect(readableGitLabProjects(broken.options, ids)).rejects.toBeInstanceOf(ScmError);
    }
  });
});
