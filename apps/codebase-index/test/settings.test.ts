import { describe, expect, it } from "vitest";
import { loadSettings } from "../src/settings";

const token = { AF_CODEBASE_INDEX_GITLAB_TOKEN: "reporter" };

describe("the settings of the job", () => {
  it("need something to read, and a token of their own for GitLab", () => {
    expect(() => loadSettings({ AF_CODEBASE_INDEX_GITLAB: "", ...token })).toThrow(
      "Set AF_CODEBASE_INDEX_GITLAB",
    );
    for (const other of [{}, { GITLAB_TOKEN: "a chat's" }, { AF_CODEBASE_INDEX_GITLAB_TOKEN: "" }])
      expect(() => loadSettings({ ...other, AF_CODEBASE_INDEX_GITLAB: "acme" })).toThrow(
        "AF_CODEBASE_INDEX_GITLAB_TOKEN",
      );
    expect(loadSettings({ AF_CODEBASE_INDEX_GITLAB: "acme", ...token })).toMatchObject({
      AF_CODEBASE_INDEX_GITLAB: { names: ["acme"], except: [] },
      AF_CODEBASE_INDEX_GITHUB: { names: [], except: [] },
      AF_CODEBASE_INDEX_DB_SCHEMA: "codebase_index",
      AF_CODEBASE_INDEX_MAX: 4,
    });
  });

  it("name groups, projects and what to leave out", () => {
    const { AF_CODEBASE_INDEX_GITLAB: gitlab } = loadSettings({
      ...{ ...token, AF_CODEBASE_INDEX_GITLAB: "acme, other/app\n!acme/archive" },
    });
    expect(gitlab).toEqual({ names: ["acme", "other/app"], except: ["acme/archive"] });
    const github = loadSettings({ AF_CODEBASE_INDEX_GITHUB: "me, you/app" });
    expect(github.AF_CODEBASE_INDEX_GITHUB.names).toEqual(["me", "you/app"]);
    for (const wrong of ["*", "https://code.example.com/acme", "acme!old"])
      expect(() => loadSettings({ ...token, AF_CODEBASE_INDEX_GITLAB: wrong })).toThrow();
  });

  it("name the database users that may read the index", () => {
    const readers = (users?: string) =>
      loadSettings({ AF_CODEBASE_INDEX_GITHUB: "me", AF_CODEBASE_INDEX_READERS: users })
        .AF_CODEBASE_INDEX_READERS;
    expect(readers()).toEqual([]);
    expect(readers("chats@acme.iam, admin,")).toEqual(["chats@acme.iam", "admin"]);
  });

  it("limit how many repositories are read at once", () => {
    const most = (AF_CODEBASE_INDEX_MAX: string) =>
      loadSettings({ AF_CODEBASE_INDEX_GITHUB: "me", AF_CODEBASE_INDEX_MAX });
    expect(most("16").AF_CODEBASE_INDEX_MAX).toBe(16);
    for (const wrong of ["0", "33", "many"]) expect(() => most(wrong)).toThrow();
  });
});
