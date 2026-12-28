import { describe, expect, it } from "vitest";
import {
  coverage,
  covered,
  GITHUB_SCOPE,
  GITLAB_SCOPE,
  leftOut,
  listedNames,
  repositoryChoice,
  scopes,
  withCoverage,
} from "../src";

describe("the names of groups and repositories in a setting", () => {
  const gitlab = (value: string) => scopes(GITLAB_SCOPE).parse(value);

  it("are read with what they leave out", () => {
    expect(scopes(GITLAB_SCOPE).parse(undefined)).toEqual({ names: [], except: [] });
    // What is inside another name is covered by it.
    expect(gitlab("acme, other/app,\nACME, acme/pay/api, acme-labs !acme/old")).toEqual({
      names: ["acme", "other/app", "acme-labs"],
      except: ["acme/old"],
    });
  });

  it("are refused when they are something else", () => {
    for (const wrong of ["*", "https://code.test/acme", "acme/", "!", "acme!old"])
      expect(() => gitlab(wrong)).toThrow("is not a name or a path");
    expect(() => scopes(GITHUB_SCOPE).parse("me/app/sub")).toThrow("me/app/sub");
  });

  it("leave out a group with all that is in it", () => {
    const named = gitlab("acme !acme/Old !acme/shop");
    expect(leftOut(named, "acme/old/api")).toBe(true);
    expect(leftOut(named, "Acme/Shop")).toBe(true);
    expect(leftOut(named, "acme/shopping")).toBe(false);
  });

  it("cover what is in a group that is named, and not left out", () => {
    const named = gitlab("acme other/app !acme/old");
    const all = ["Acme/shop", "acme/pay/api", "other/app", "acme/old/api", "acmes/shop", "other/x"];
    expect(all.filter((repository) => covered(named, repository))).toEqual([
      "Acme/shop",
      "acme/pay/api",
      "other/app",
    ]);
  });

  it("go by what is closest to a repository", () => {
    const named = gitlab("acme !acme/old acme/old/api !acme/old/api/docs");
    expect(named.names).toEqual(["acme", "acme/old/api"]);
    const all = ["acme/shop", "acme/old/x", "acme/old/api", "acme/old/api/docs/a"];
    expect(all.map((repository) => covered(named, repository))).toEqual([true, false, true, false]);
    expect(all.map((repository) => leftOut(named, repository))).toEqual([false, true, false, true]);
    // The list of the group has the other one on it.
    expect(listedNames(named)).toEqual(["acme"]);
    // The same name for both is left out.
    expect(covered(gitlab("acme !acme"), "acme/shop")).toBe(false);
  });
});

describe("picking groups and repositories one by one", () => {
  const none = { names: [], except: [] };

  it("covers a group with all that is in it, except for what is taken out again", () => {
    let picked = withCoverage(none, "acme", true);
    expect(picked).toEqual({ names: ["acme"], except: [] });
    expect(coverage(picked, "acme/pay/api")).toBe("all");
    picked = withCoverage(picked, "acme/pay", false);
    expect(picked).toEqual({ names: ["acme"], except: ["acme/pay"] });
    expect(["acme", "acme/pay", "acme/web"].map((path) => coverage(picked, path))).toEqual([
      "some",
      "none",
      "all",
    ]);
    picked = withCoverage(picked, "acme/pay/api", true);
    expect(picked).toEqual({ names: ["acme", "acme/pay/api"], except: ["acme/pay"] });
    expect(coverage(picked, "acme/pay")).toBe("some");
    // Picking the group once more forgets what was said about its parts.
    expect(withCoverage(picked, "Acme", true)).toEqual({ names: ["Acme"], except: [] });
    expect(withCoverage(picked, "acme", false)).toEqual(none);
  });

  it("undoes itself", () => {
    const start = { names: ["acme"], except: ["acme/old"] };
    const without = withCoverage(start, "acme/pay", false);
    expect(withCoverage(without, "acme/pay", true)).toEqual(start);
    expect(withCoverage(withCoverage(none, "a/b", true), "a/b", false)).toEqual(none);
  });

  it("is checked when it comes from elsewhere", () => {
    const github = { names: [], except: [] };
    const gitlab = { names: ["acme", "acme/pay"], except: [] };
    expect(repositoryChoice.parse({ gitlab, github })).toEqual({
      gitlab: { names: ["acme"], except: [] },
      github,
    });
    for (const wrong of ["", "https://code.test", "a/b?c"])
      expect(() =>
        repositoryChoice.parse({ gitlab: { names: [wrong], except: [] }, github }),
      ).toThrow();
    expect(() => repositoryChoice.parse({ gitlab })).toThrow();
  });
});
