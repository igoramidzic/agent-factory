import { describe, expect, it } from "vitest";
import { gitlabBrowser } from "../src";

const signal = new AbortController().signal;
const group = (full_path: string) => ({ full_path });
const project = (path_with_namespace: string) => ({ path_with_namespace });

/** GitLab with these answers by path. What it was asked is in `asked`. */
function browser(answers: Record<string, (query: URLSearchParams) => object[]>, groups?: string[]) {
  const asked: URL[] = [];
  const gitlab = gitlabBrowser({
    url: "https://code.test",
    token: "t",
    groups,
    fetch: async (input) => {
      const url = new URL(input);
      asked.push(url);
      const answer = answers[decodeURIComponent(url.pathname.replace("/api/v4", ""))];
      return answer
        ? Response.json(answer(url.searchParams))
        : Response.json({ message: "404 Group Not Found" }, { status: 404 });
    },
  });
  return { gitlab, asked };
}

describe("looking around on GitLab", () => {
  it("opens one group after the other", async () => {
    const { gitlab, asked } = browser({
      "/groups": () => [group("acme")],
      "/groups/acme/pay/subgroups": () => [group("acme/pay/core")],
      "/groups/acme/pay/projects": () => [project("acme/pay/api")],
    });
    expect(await gitlab.open(null, signal)).toMatchObject({ groups: ["acme"], repositories: [] });
    // Not every public group of the instance.
    expect(asked[0]!.searchParams.get("all_available")).toBe("false");
    expect(await gitlab.open("acme/pay", signal)).toEqual({
      groups: ["acme/pay/core"],
      repositories: ["acme/pay/api"],
      partial: false,
    });
    await expect(gitlab.open("gone", signal)).rejects.toThrow("404");
  });

  it("starts at the highest groups that a member of subgroups can see", async () => {
    const { gitlab } = browser({
      "/groups": (query) =>
        query.has("top_level_only")
          ? []
          : [group("acme/pay"), group("acme/pay/core"), group("acme/payments")],
    });
    expect((await gitlab.open(null, signal)).groups).toEqual(["acme/pay", "acme/payments"]);
  });

  it("follows long lists, and says when it stopped", async () => {
    const page = (length: number) => Array.from({ length }, (_, at) => project(`acme/p${at}`));
    const until = (last: number) =>
      browser({
        "/groups/acme/subgroups": () => [],
        "/groups/acme/projects": (query) => page(Number(query.get("page")) < last ? 100 : 5),
      }).gitlab.open("acme", signal);
    const two = await until(2);
    expect([two.repositories.length, two.partial]).toEqual([105, false]);
    const many = await until(99);
    expect([many.repositories.length, many.partial]).toEqual([1000, true]);
  });

  it("stays in the groups of the service", async () => {
    const { gitlab, asked } = browser(
      {
        "/groups/acme/descendant_groups": () => [group("acme/pay")],
        "/groups/acme/projects": () => [project("acme/pay/api")],
      },
      ["acme"],
    );
    expect(await gitlab.open(null, signal)).toMatchObject({ groups: ["acme"] });
    await expect(gitlab.open("other", signal)).rejects.toThrow("not in the groups");
    expect(asked).toEqual([]);
    expect(await gitlab.find("pay", signal)).toEqual({
      groups: ["acme/pay"],
      repositories: ["acme/pay/api"],
      partial: false,
    });
  });

  it("searches what the account is a member of", async () => {
    const { gitlab, asked } = browser({
      "/groups": () => [group("acme/pay")],
      "/projects": () => [project("acme/pay/api"), project("acme/api-pay")],
    });
    expect(await gitlab.find("pay", signal)).toMatchObject({
      groups: ["acme/pay"],
      repositories: ["acme/api-pay", "acme/pay/api"],
    });
    expect(asked[1]!.searchParams.get("membership")).toBe("true");
  });
});
