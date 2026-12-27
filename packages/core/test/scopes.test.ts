import { describe, expect, it } from "vitest";
import { covered, GITHUB_SCOPE, GITLAB_SCOPE, leftOut, scopes } from "../src";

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
      ...["Acme/shop", "acme/pay/api", "other/app"],
    ]);
  });
});
