import { describe, expect, it } from "vitest";
import { checkChoice, loadSettings, namedIn } from "../src/settings";

const token = { AF_CODEBASE_INDEX_GITLAB_TOKEN: "reporter" };

describe("the settings of the job", () => {
  it("need something to read, and a token of their own for GitLab", () => {
    const check = (source: Record<string, string | undefined>) => {
      const settings = loadSettings(source);
      return checkChoice(namedIn(settings), settings);
    };
    expect(() => check({ AF_CODEBASE_INDEX_GITLAB: "", ...token })).toThrow(
      "set AF_CODEBASE_INDEX_GITLAB",
    );
    expect(() => check({ AF_CODEBASE_INDEX_GITLAB: "acme", ...token })).not.toThrow();
    expect(() => check({ AF_CODEBASE_INDEX_GITHUB: "me" })).not.toThrow();
    for (const other of [{}, { GITLAB_TOKEN: "a chat's" }, { AF_CODEBASE_INDEX_GITLAB_TOKEN: "" }])
      expect(() => check({ ...other, AF_CODEBASE_INDEX_GITLAB: "acme" })).toThrow(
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

  it("reset the index by a time", () => {
    const before = (time: string) =>
      loadSettings({ AF_CODEBASE_INDEX_GITHUB: "me", AF_CODEBASE_INDEX_RESET_BEFORE: time })
        .AF_CODEBASE_INDEX_RESET_BEFORE;
    expect(before("")).toBeUndefined();
    expect(before("2026-03-01T12:00:00Z")).toEqual(new Date("2026-03-01T12:00:00Z"));
    for (const wrong of ["true", "yesterday", "2026-03-01"]) expect(() => before(wrong)).toThrow();
  });

  it("limit how many repositories are read at once", () => {
    const most = (AF_CODEBASE_INDEX_MAX: string) =>
      loadSettings({ AF_CODEBASE_INDEX_GITHUB: "me", AF_CODEBASE_INDEX_MAX });
    expect(most("16").AF_CODEBASE_INDEX_MAX).toBe(16);
    for (const wrong of ["0", "33", "many"]) expect(() => most(wrong)).toThrow();
  });
});
