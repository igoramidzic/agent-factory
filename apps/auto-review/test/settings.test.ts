import { describe, expect, it } from "vitest";
import { loadSettings } from "../src/settings";

describe("the settings", () => {
  it("name nothing to review and a schema of their own until they are set", () => {
    const settings = loadSettings({ AF_AUTO_REVIEW_GITLAB: "", AF_AUTO_REVIEW_MODEL: "" });
    expect(settings).toMatchObject({
      AF_AUTO_REVIEW_GITLAB: { names: [], except: [] },
      AF_AUTO_REVIEW_GITHUB: { names: [], except: [] },
      AF_AUTO_REVIEW_DB_SCHEMA: "auto_review",
      AF_AUTO_REVIEW_HOST: "127.0.0.1",
      AF_AUTO_REVIEW_MAX: 4,
      PORT: 8090,
    });
    expect(settings.AF_AUTO_REVIEW_MODEL).toBeUndefined();
  });

  it("need an account of the service's own for GitLab", () => {
    const token = { AF_AUTO_REVIEW_GITLAB_TOKEN: "bot" };
    const names = (AF_AUTO_REVIEW_GITLAB: string) =>
      loadSettings({ ...token, AF_AUTO_REVIEW_GITLAB }).AF_AUTO_REVIEW_GITLAB;
    // What is inside another name is covered by it.
    expect(names("acme, other/app,\nACME, acme/pay/api, acme-labs !acme/old")).toEqual({
      names: ["acme", "other/app", "acme-labs"],
      except: ["acme/old"],
    });
    for (const wrong of ["*", "https://code.test/acme", "acme/", "!", "acme!old"])
      expect(() => names(wrong)).toThrow();
    for (const other of [{}, { GITLAB_TOKEN: "a chat's" }, { AF_AUTO_REVIEW_GITLAB_TOKEN: "" }])
      expect(() => loadSettings({ ...other, AF_AUTO_REVIEW_GITLAB: "acme" })).toThrow(
        "AF_AUTO_REVIEW_GITLAB_TOKEN",
      );
  });

  it("take how many evaluations run at once from the setting's old name, too", () => {
    const atOnce = (source: Record<string, string>) =>
      loadSettings(source).AF_AUTO_REVIEW_EVALUATIONS;
    expect(atOnce({})).toBe(0);
    expect(atOnce({ AF_AUTO_REVIEW_EXPERIMENTS: "2" })).toBe(2);
    expect(atOnce({ AF_AUTO_REVIEW_EXPERIMENTS: "2", AF_AUTO_REVIEW_EVALUATIONS: "3" })).toBe(3);
    expect(atOnce({ AF_AUTO_REVIEW_EXPERIMENTS: "", AF_AUTO_REVIEW_EVALUATIONS: "" })).toBe(0);
  });

  it("name owners and repositories on GitHub", () => {
    const names = (AF_AUTO_REVIEW_GITHUB: string) =>
      loadSettings({ AF_AUTO_REVIEW_GITHUB }).AF_AUTO_REVIEW_GITHUB.names;
    expect(names("me, you/app, you/app.js")).toEqual(["me", "you/app", "you/app.js"]);
    for (const wrong of ["me/app/sub", "https://github.com/me", "github.com/me"])
      expect(() => names(wrong)).toThrow();
  });
});
