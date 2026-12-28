// @vitest-environment jsdom
import { render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ago,
  app,
  common,
  detail,
  HOUR,
  index,
  job,
  link,
  listed,
  MINUTE,
  plan,
  repository,
  run,
  SECOND,
  shop,
} from "./answers";
import { Failure, open, where } from "./open";
import { Written } from "../src/web/components/written";

const rowOf = (name: string | RegExp) => screen.getByRole("link", { name }).closest("tr")!;
const LINES = `${app.gitlabUrl}/acme/shop/-/blob/${shop.sha}`;

describe("a long name", () => {
  it("goes on behind one of its parts, and copies as it is written", () => {
    const parts = (name: string) => {
      const { container } = render(<Written>{name}</Written>);
      expect(container.textContent).toBe(name);
      return container.firstElementChild!.innerHTML.replace(/<span[^>]*>/, "[").split("<wbr>");
    };
    expect(parts("com.acme:shop_api")).toEqual(["com.", "acme:", "shop_", "api"]);
    // The file stays in one piece as long as a line has room for it.
    expect(parts("…/src/Order.java:120")).toEqual(["…/", "src/[Order.", "java:120</span>"]);
    expect(parts("…/Order.java:120")).toEqual(["[…/", "Order.", "java:120</span>"]);
    expect(parts("https://localhost:8080/a")).toEqual(["https://", "localhost:8080/", "a"]);
  });
});

describe("the repositories", () => {
  const answers = {
    "/index": index(),
    "/index/filters": {
      groups: [{ name: "acme", count: 12 }],
      languages: [{ name: "Java", count: 7 }],
    },
  };

  it("are listed with what they are and how they stand", async () => {
    const failure = "The archive is larger than 200 MB.";
    open("/index/repositories", {
      ...answers,
      "/index/repositories": listed(
        repository(common, { usedBy: 41 }),
        repository(shop, { state: "failed", failure }),
      ),
    });
    expect(await screen.findByRole("link", { name: "acme/common" })).toBeTruthy();
    expect(rowOf("acme/common").textContent).toContain("Sells things.");
    expect(within(rowOf("acme/common")).getByText("41")).toBeTruthy();
    expect(within(rowOf("acme/common")).queryByText("Up to date")).toBeNull();
    expect(within(rowOf("acme/shop")).getByText("Could not be read")).toBeTruthy();
    expect(within(rowOf("acme/shop")).getByText(failure)).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Up to date as of 3 h ago/ })).toBeTruthy();
  });

  it("are found by typing, by filter and page by page, and the address keeps it", async () => {
    const { user, asked } = open("/index/repositories", {
      ...answers,
      "/index/repositories": ({ query: { skip } }) => ({
        total: 120,
        rows: [skip === "0" ? repository(shop) : repository(common)],
      }),
    });
    const last = () => asked("/index/repositories").at(-1)!.query;
    await screen.findByRole("link", { name: "acme/shop" });
    await user.click(screen.getByRole("button", { name: "Next page" }));
    await screen.findByRole("link", { name: "acme/common" });
    expect(screen.getByText("51–100 of 120")).toBeTruthy();
    expect([last().skip, where()]).toEqual(["50", "/index/repositories?page=2"]);
    // Another question starts at the first page.
    await user.type(screen.getByRole("searchbox"), "shop");
    await waitFor(() => expect(last()).toMatchObject({ text: "shop", skip: "0" }));
    await user.click(screen.getByRole("combobox", { name: "Language" }));
    await user.click(screen.getByRole("option", { name: /Java/ }));
    await waitFor(() => expect(last()).toMatchObject({ text: "shop", language: "Java" }));
    expect(where()).toBe("/index/repositories?q=shop&language=Java");
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(last().text).toBeUndefined());
  });

  it("say why there are none", async () => {
    const { user } = open("/index/repositories?q=nothing", {
      ...answers,
      "/index/repositories": listed(),
    });
    expect(await screen.findByText("No repository fits these filters.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(await screen.findByText(/^The index is empty\. A run fills it/)).toBeTruthy();
  });

  it("lead back from a page that is no longer there", async () => {
    const { user } = open("/index/repositories?page=9", {
      ...answers,
      "/index/repositories": ({ query: { skip } }) =>
        skip === "0" ? listed(repository(shop)) : { total: 0, rows: [] },
    });
    await user.click(await screen.findByRole("button", { name: "Go to its first page" }));
    expect(await screen.findByRole("link", { name: "acme/shop" })).toBeTruthy();
  });
});

describe("a repository", () => {
  const at = "/index/repositories/1";

  it("shows what it uses, with the line of code that says so on each side", async () => {
    const { user, asked } = open(at, {
      [at]: detail(),
      [`${at}/linked`]: ({ query }) =>
        listed({
          repository: common,
          count: 2,
          names: query.other ? [link, { ...link, used: { ...link.used, key: "x" } }] : [link],
        }),
    });
    expect(await screen.findByRole("heading", { name: /^GitLab\s*acme\/shop$/ })).toBeTruthy();
    // Nobody uses it, so it opens with what it uses itself.
    expect(asked(`${at}/linked`)[0]!.query.side).toBe("uses");
    const used = await screen.findByRole("link", { name: "app/pom.xml:7" });
    expect(used.getAttribute("href")).toBe(`${LINES}/app/pom.xml#L7`);
    expect(screen.getByText("and 2 more files")).toBeTruthy();
    expect(screen.getByRole("link", { name: "pom.xml:2" }).getAttribute("href")).toBe(
      `https://github.com/acme/common/blob/${common.sha}/pom.xml#L2`,
    );
    expect(screen.getByRole("link", { name: "com.acme:common" }).getAttribute("href")).toBe(
      "/index/name?kind=package&key=com.acme%3Acommon",
    );
    await user.click(screen.getByRole("button", { name: "Show all 2 names" }));
    await waitFor(() => expect(asked(`${at}/linked`).at(-1)!.query.other).toBe("2"));
    await waitFor(() => expect(screen.getAllByText("com.acme:common").length).toBe(3));
    // One can walk along: to the other, and to its page from the picture as well.
    expect(
      screen.getAllByRole("link", { name: /common$/ }).map((link) => link.getAttribute("href")),
    ).toContain("/index/repositories/2");
  });

  it("says that the other names could not be loaded, and tries again", async () => {
    let slow = true;
    const names = [link, { ...link, used: { ...link.used, key: "x" } }];
    const { user } = open(at, {
      [at]: detail(),
      [`${at}/linked`]: ({ query }) => {
        if (query.other && slow)
          return new Failure(503, { message: "timeout", area: "index", problem: "slow" });
        return listed({ repository: common, count: 2, names: query.other ? names : [link] });
      },
    });
    await user.click(await screen.findByRole("button", { name: "Show all 2 names" }));
    expect(await screen.findByText("timeout")).toBeTruthy();
    slow = false;
    await user.click(screen.getByRole("button", { name: "Show all 2 names" }));
    await waitFor(() => expect(screen.getAllByText("com.acme:common").length).toBe(3));
    expect(screen.queryByText("timeout")).toBeNull();
  });

  it.each([
    [1, /^The last try to read it failed/],
    [3, /^The last 3 tries to read it failed, most recently/],
  ])("tells why it could not be read. Tries: %i", async (attempts, text) => {
    open(at, {
      [at]: detail({ failure: "No access.", attempts, attemptedAt: ago(2.5 * HOUR) }),
      [`${at}/linked`]: listed(),
    });
    expect(await screen.findByText("No access.")).toBeTruthy();
    expect(screen.getByText(text)).toBeTruthy();
  });

  it("shows its README on request", async () => {
    const { user } = open(at, { [at]: detail(), [`${at}/linked`]: listed() });
    expect(await screen.findByRole("button", { name: /README/ })).toBeTruthy();
    expect(screen.queryByText("# Shop")).toBeNull();
    await user.click(screen.getByRole("button", { name: /README/ }));
    expect(screen.getByText("# Shop")).toBeTruthy();
  });

  it("lists all its names, also those that lead out of the index", async () => {
    const own = { ...link.used, role: "uses" };
    const { user, asked } = open(at, {
      [at]: detail(),
      [`${at}/linked`]: listed(),
      [`${at}/names`]: ({ query }) =>
        query.role === "provides"
          ? listed()
          : listed(
              { ...own, others: { count: 1, one: common } },
              {
                ...own,
                key: "react",
                name: "react",
                places: [],
                files: 0,
                others: { count: 0, one: null },
              },
            ),
    });
    await user.click(await screen.findByRole("link", { name: /^All its names\s*34$/ }));
    expect(where()).toBe(`${at}?tab=names`);
    await screen.findByRole("link", { name: "react" });
    expect(within(rowOf("react")).getByText("Nobody in the index")).toBeTruthy();
    expect(within(rowOf("react")).getAllByText("Follows from its name").length).toBe(2);
    await user.click(screen.getByRole("button", { name: /^It provides\s*4$/ }));
    await waitFor(() => expect(asked(`${at}/names`).at(-1)!.query.role).toBe("provides"));
    expect(await screen.findByText("No name fits these filters.")).toBeTruthy();
  });

  it("shows what a change of it can reach, step by step", async () => {
    const reached = (id: string, step: number, through: typeof shop | null) => ({
      repository: { ...common, id, slug: `acme/user-${id}` },
      step,
      through,
      kind: "package",
      key: "npm:shop-api",
      name: "shop-api",
      detail: "2.0",
      place: { path: "package.json", line: 9 },
    });
    open(`${at}?tab=reach`, {
      [at]: detail({ usedBy: 1 }),
      [`${at}/reach`]: [reached("5", 1, null), reached("6", 2, { ...common, slug: "acme/user-5" })],
    });
    expect(await screen.findByRole("heading", { name: "Uses it directly 1" })).toBeTruthy();
    const second = screen.getByRole("heading", { name: "Builds in one of those 1" });
    const step = within(second.parentElement!);
    expect(step.getByRole("link", { name: "acme/user-6" }).getAttribute("href")).toBe(
      "/index/repositories/6?tab=reach",
    );
    expect(step.getByRole("link", { name: "acme/user-5" })).toBeTruthy();
    expect(step.getByRole("link", { name: "package.json:9" })).toBeTruthy();
    expect(step.getByRole("link", { name: "shop-api" }).getAttribute("href")).toBe(
      "/index/name?kind=package&key=npm%3Ashop-api",
    );
  });

  it("shows what the agent of a chat reads about it", async () => {
    const { user, asked } = open(`${at}?tab=answers`, {
      [at]: detail(),
      "/index/answer": ({ query: { tool } }) => ({ text: `The text of ${tool}.`, milliseconds: 9 }),
    });
    expect(await screen.findByText("The text of describe_repository.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Who depends on it" }));
    expect(await screen.findByText("The text of find_dependents.")).toBeTruthy();
    expect(asked("/index/answer").at(-1)!.query).toEqual({
      tool: "find_dependents",
      repository: "acme/shop",
    });
  });

  it("says that it is not there", async () => {
    open(at, { [at]: new Failure(404, { message: "The index has no such repository." }) });
    expect(await screen.findByText("The index has no such repository.")).toBeTruthy();
    // The way back to all of them, beside the one in the navigation.
    const back = within(screen.getByRole("main")).getByRole("link", { name: "Repositories" });
    expect(back.getAttribute("href")).toBe("/index/repositories");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

describe("shared names", () => {
  const row = {
    kind: "package",
    key: "com.acme:common",
    name: "com.acme:common",
    versions: 2,
    provides: { count: 1, one: common },
    uses: { count: 30, one: null },
  };

  it("are those of these repositories first, and say where else a search has its hits", async () => {
    const { user, asked } = open("/index/names", {
      "/index/names": ({ query }) =>
        query.text
          ? { here: 0, elsewhere: 3, rows: query.from === "elsewhere" ? [row] : [] }
          : { here: 1, elsewhere: 800, rows: [row] },
    });
    await screen.findByRole("link", { name: "com.acme:common" });
    // One of the two is only for narrow screens.
    const [provider] = within(rowOf("com.acme:common")).getAllByRole("link", {
      name: "acme/common",
    });
    expect(provider!.getAttribute("href")).toBe("/index/repositories/2");
    expect(rowOf("com.acme:common").textContent).toMatch(/30\s*repositories/);
    expect(screen.getByRole("button", { name: /^From elsewhere\s*800$/ })).toBeTruthy();
    await user.type(screen.getByRole("searchbox"), "react");
    await user.click(await screen.findByRole("button", { name: "Show 3 names from elsewhere" }));
    await waitFor(() => expect(asked("/index/names").at(-1)!.query.from).toBe("elsewhere"));
    expect(await screen.findByRole("link", { name: "com.acme:common" })).toBeTruthy();
    // Nobody here provides them, so there is nothing to say about it.
    expect(screen.queryByRole("columnheader", { name: "Provided by" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "3 names" })).toBeTruthy();
  });

  it("have a page with who provides and who uses each, and in which version", async () => {
    const end = (repository: typeof shop, more: object) => ({ ...link.used, repository, ...more });
    const { user, asked } = open("/index/name?kind=package&key=com.acme%3Acommon", {
      "/index/name": {
        kind: "package",
        key: "com.acme:common",
        name: "com.acme:common",
        common: false,
        provides: 1,
        uses: 3,
        versions: [
          { detail: "1.2", count: 2 },
          { detail: "1.0", count: 1 },
        ],
      },
      "/index/name/ends": ({ query }) =>
        query.role === "provides"
          ? listed(end(common, link.provided))
          : listed(end(shop, {}), end({ ...shop, id: "3", slug: "acme/old" }, { name: "common" })),
    });
    expect(
      await screen.findByRole("heading", { name: /^Package\s*com\.acme:common$/ }),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Used by 3" })).toBeTruthy();
    await screen.findByRole("link", { name: "acme/old" });
    // It is written in another way there.
    expect(rowOf("acme/old").textContent).toContain("as common");
    expect(within(rowOf("acme/shop")).getByText("1.2")).toBeTruthy();
    await user.click(screen.getByRole("combobox", { name: "Version" }));
    await user.click(screen.getByRole("option", { name: /1\.0/ }));
    await waitFor(() => expect(asked("/index/name/ends").at(-1)!.query.version).toBe("1.0"));
  });

  it("begin at the top of the page, also when one leads to another", async () => {
    const other = { ...row, key: "com.acme:money", name: "com.acme:money" };
    const { user } = open("/index/name?kind=package&key=com.acme%3Acommon", {
      "/index/name": ({ query }) => ({
        kind: "package",
        key: query.key,
        name: query.key,
        common: false,
        provides: 1,
        uses: 60,
        versions: [],
      }),
      "/index/name/ends": { total: 60, rows: [{ ...link.used, repository: shop }] },
      "/index/find": { repositories: [], names: [other] },
    });
    await screen.findByRole("heading", { name: /^Package\s*com\.acme:common$/ });
    const main = screen.getByRole("main");
    main.scrollTop = 500;
    // Another part of the same list leaves the view where it is.
    await user.click((await screen.findAllByRole("button", { name: "Next page" }))[0]!);
    await waitFor(() => expect(where()).toContain("from=2"));
    expect(main.scrollTop).toBe(500);
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox", { name: /^Go to/ }), "money");
    await user.click(await screen.findByRole("option", { name: /com\.acme:money/ }));
    await screen.findByRole("heading", { name: /^Package\s*com\.acme:money$/ });
    expect(main.scrollTop).toBe(0);
  });

  it("tie nobody when too many provide them", async () => {
    open("/index/name?kind=service&key=api", {
      "/index/name": {
        kind: "service",
        key: "api",
        name: "api",
        common: true,
        provides: 9,
        uses: 0,
        versions: [],
      },
      "/index/name/ends": listed(),
    });
    expect(await screen.findByText(/^9 repositories provide it, so it does not tell/)).toBeTruthy();
    expect(screen.getByText(/^No other repository uses it/)).toBeTruthy();
  });
});

describe("what a chat gets", () => {
  it("is asked with a form, and the address keeps the question", async () => {
    const { user, asked } = open("/index/answers", {
      "/index/answer": { text: "acme/shop uses it.", milliseconds: 12 },
    });
    await user.click(await screen.findByRole("button", { name: /^Where a name is used/ }));
    await user.type(screen.getByRole("textbox", { name: "Name" }), "/v1/orders{Enter}");
    expect(await screen.findByText("acme/shop uses it.")).toBeTruthy();
    expect(screen.getByText('find_references({"name":"/v1/orders"})')).toBeTruthy();
    expect(asked("/index/answer").at(-1)!.query).toEqual({
      tool: "find_references",
      name: "/v1/orders",
    });
    expect(where()).toBe("/index/answers?name=%2Fv1%2Forders&tool=find_references");
    // The answer belongs to the question that was asked.
    await user.click(screen.getByRole("button", { name: /^Search/ }));
    expect(screen.queryByText("acme/shop uses it.")).toBeNull();
  });
});

describe("runs", () => {
  const answers = {
    "/index": index(),
    "/index/job": job(),
    "/index/job/plan": plan(),
    "/index/runs": listed(run()),
  };
  const started = job({
    state: "running",
    startedAt: ago(5 * SECOND),
    run: "run-2",
    lines: [
      {
        number: 1,
        at: ago(4 * SECOND),
        severity: "INFO",
        message: "Reading repositories",
        fields: {},
      },
      {
        number: 2,
        at: ago(SECOND),
        severity: "WARNING",
        message: "Could not read a repository",
        fields: { repository: "acme/shop", reason: "No access." },
      },
    ],
  });

  it("start when somebody says so, and can be followed and stopped", async () => {
    let now = job();
    const running = run({ id: "run-2", outcome: "running", finishedAt: null, waiting: 5, read: 4 });
    const { user, asked } = open("/index/runs", {
      ...answers,
      "/index": () => index(now.state === "running" ? { running } : {}),
      "/index/job": () => now,
      "POST /index/job": () => (now = started),
      "POST /index/job/stop": () => (now = { ...started, state: "stopping" }),
    });
    const start = await screen.findByRole("button", { name: "Start a run" });
    // It says what it will do before.
    expect(await screen.findByText("without acme/archive")).toBeTruthy();
    expect(screen.getByText("None, so no model is called")).toBeTruthy();
    await user.click(start);
    expect(await screen.findByText("4 of 9 repositories read")).toBeTruthy();
    expect(asked("/index/job").find(({ body }) => body)!.body).toEqual({
      dropping: 0,
      reset: false,
    });
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("4");
    const log = screen.getByRole("log");
    expect(log.textContent).toContain("Reading repositories");
    expect(log.textContent).toContain("reason: No access.");
    await user.click(screen.getByRole("button", { name: "Only problems (1)" }));
    expect(log.textContent).not.toContain("Reading repositories");
    await user.click(screen.getByRole("button", { name: "Stop the run" }));
    expect(await screen.findByRole("button", { name: "Stopping…" })).toBeTruthy();
    expect(asked("/index/job/stop").length).toBe(1);
  });

  it.each([
    [{ count: 0, older: 0 }, "All of them", "The index has none of them yet"],
    [{ count: 120, older: 0 }, "What is new or has changed", undefined],
    [{ count: 120, older: 120 }, "All of them again", /^An older version of the job read them/],
    [
      { count: 120, older: 7 },
      "What is new or has changed, and 7 others again",
      /^An older version of the job/,
    ],
  ])("tell how much they read, with %o in the index", async (kept, text, why) => {
    open("/index/runs", { ...answers, "/index/job/plan": plan({ kept }) });
    const reads = (await screen.findByText("This run reads")).nextElementSibling!;
    expect(reads.firstChild!.textContent).toBe(text);
    if (why) expect(within(reads as HTMLElement).getByText(why)).toBeTruthy();
    else expect(reads.childElementCount).toBe(0);
  });

  it("ask before they take repositories out of the index", async () => {
    const { user, asked } = open("/index/runs", {
      ...answers,
      "/index/job/plan": plan({ dropped: { count: 7, first: ["old/a", "old/b"] } }),
      "POST /index/job": started,
    });
    await user.click(await screen.findByRole("button", { name: "Start a run" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Remove 7 repositories from the index?" }),
    );
    expect(dialog.getByText(/a run removes them: old\/a, old\/b and 5 others\./)).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(asked("/index/job").some(({ body }) => body)).toBe(false);
    await user.click(screen.getByRole("button", { name: "Start a run" }));
    await user.click(await screen.findByRole("button", { name: "Start and remove them" }));
    await waitFor(() =>
      expect(asked("/index/job").find(({ body }) => body)?.body).toEqual({
        dropping: 7,
        reset: false,
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("say why one could not start", async () => {
    const message = "A run is in progress. It was started elsewhere.";
    const { user } = open("/index/runs", {
      ...answers,
      "POST /index/job": new Failure(409, { message }),
    });
    await user.click(await screen.findByRole("button", { name: "Start a run" }));
    expect((await screen.findByText(message)).getAttribute("role")).toBe("alert");
  });

  it.each([
    ["nothing", null, /^No repositories are chosen/],
    ["token", null, /^Something on GitLab is chosen, and there is no token/],
    ["invalid", "AF_CODEBASE_INDEX_MAX: not a number.", /AF_CODEBASE_INDEX_MAX: not a number\./],
  ] as const)(
    "cannot start when the settings say %s, and tell what to do",
    async (problem, said, text) => {
      open("/index/runs", { ...answers, "/index/job/plan": plan({ problem, said }) });
      expect(await screen.findByText(text)).toBeTruthy();
      const start = screen.getByRole("button", { name: "Start a run" });
      expect((start as HTMLButtonElement).disabled).toBe(true);
    },
  );

  it("reset the index only once somebody has read what that means", async () => {
    const { user, asked } = open("/index/runs", {
      ...answers,
      "/index/job/plan": plan({ dropped: { count: 1, first: ["old/a"] } }),
      "POST /index/job": started,
    });
    await user.click(await screen.findByRole("button", { name: "Reset the index" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Reset the index?" }));
    expect(dialog.getByText(/deletes what the index knows of 12 repositories/)).toBeTruthy();
    expect(dialog.getByText(/a run removes it: old\/a\./)).toBeTruthy();
    expect(asked("/index/job").some(({ body }) => body)).toBe(false);
    await user.click(dialog.getByRole("button", { name: "Reset the index" }));
    await waitFor(() =>
      expect(asked("/index/job").find(({ body }) => body)?.body).toEqual({
        dropping: 1,
        reset: true,
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  describe("in a deployment that names the job", () => {
    const deployed = {
      "/app": { ...app, deployed: true, startsRuns: true },
      "/index/runs": listed(run()),
    };
    const starting = (more = {}) => ({
      at: ago(20 * SECOND),
      by: "Ada",
      reset: false,
      late: false,
      log: "https://console.example.test/logs",
      ...more,
    });

    it("start there, and are followed once the index knows of them", async () => {
      let pending: object | null = null;
      let state = index();
      const { user, asked } = open("/index/runs", {
        ...deployed,
        "/index": () => state,
        "/index/start": () => pending,
        "POST /index/start": () => (pending = starting()),
      });
      await user.click(await screen.findByRole("button", { name: "Start a run" }));
      expect(await screen.findByRole("heading", { name: "A run is starting" })).toBeTruthy();
      expect(screen.getByText(/^started by Ada, for/)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Open its log" }).getAttribute("href")).toBe(
        "https://console.example.test/logs",
      );
      expect(screen.queryByRole("button", { name: "Start a run" })).toBeNull();
      expect(asked("/index/start").find(({ body }) => body)!.body).toEqual({ reset: false });

      pending = null;
      state = index({ running: run({ id: "run-2", outcome: "running", finishedAt: null }) });
      expect(
        await screen.findByRole("heading", { name: "A run is in progress" }, { timeout: 8000 }),
      ).toBeTruthy();
      expect(screen.getByText(/^The job runs by itself\./)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Stop the run" })).toBeNull();
      expect(asked("/index/job")).toEqual([]);
    }, 15_000);

    it("reset the index after a question, and say why that did not work", async () => {
      const message = "This service may not reset the index.";
      const { user, asked } = open("/index/runs", {
        ...deployed,
        "/index": index(),
        "/index/start": null,
        "POST /index/start": new Failure(502, { message }),
      });
      await user.click(await screen.findByRole("button", { name: "Reset the index" }));
      const dialog = within(await screen.findByRole("dialog", { name: "Reset the index?" }));
      await user.click(dialog.getByRole("button", { name: "Reset the index" }));
      expect((await dialog.findByText(message)).getAttribute("role")).toBe("alert");
      expect(asked("/index/start").find(({ body }) => body)!.body).toEqual({ reset: true });
      await user.click(dialog.getByRole("button", { name: "Cancel" }));
      expect((await screen.findByText(message)).getAttribute("role")).toBe("alert");
    });

    it("can be started again when the last one never said anything", async () => {
      open("/index/runs", {
        ...deployed,
        "/index": null,
        "/index/start": starting({ late: true, at: ago(5.5 * MINUTE), log: null }),
      });
      expect((await screen.findByText(/has not said anything yet/)).textContent).toMatch(
        /^The run that Ada started 5\smin/,
      );
      expect(screen.queryByRole("link", { name: "Open its log" })).toBeNull();
      expect(screen.getByRole("button", { name: "Start a run" })).toBeTruthy();
      // There is nothing in the index that could be reset.
      expect(screen.queryByRole("button", { name: "Reset the index" })).toBeNull();
    });
  });

  it("cannot be started in a deployment that does not name the job, which is not asked either", async () => {
    const { asked } = open("/index/runs", { ...answers, "/app": { ...app, deployed: true } });
    expect(await screen.findByRole("heading", { name: "All runs" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start a run" })).toBeNull();
    expect(
      ["/index/job", "/index/job/plan", "/index/start"].flatMap((path) => asked(path)),
    ).toEqual([]);
  });

  it("show one that was started elsewhere, and leave it alone", async () => {
    const running = run({
      id: "run-9",
      outcome: "running",
      finishedAt: null,
      listed: 40,
      read: 0,
      waiting: 12,
      startedAt: ago(2 * MINUTE),
    });
    open("/index/runs", {
      ...answers,
      "/index": index({
        running,
        workingOn: [{ repository: shop, doing: "reading", since: ago(1.5 * MINUTE) }],
      }),
    });
    expect(await screen.findByText(/^It was started elsewhere/)).toBeTruthy();
    expect(screen.getByText("0 of 12 repositories read")).toBeTruthy();
    expect(screen.getByRole("link", { name: "acme/shop" }).closest("li")!.textContent).toMatch(
      /reading for 1\smin/,
    );
    expect(screen.queryByRole("button", { name: "Stop the run" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start a run" })).toBeNull();
  });

  it.each([
    [{ read: 3, waiting: 9 }, "3 of 12 repositories read", /This run reads 12: what is new or/],
    [{ read: 4, waiting: 36 }, "4 of 40 repositories read", /This run reads all of them\./],
    // The first run of a newer job. The index shows that all of them wait once one is read.
    [{ read: 0, waiting: 0 }, "Reading the first repositories", undefined],
  ])("tell what one in progress reads, with %o", async (counts, progress, what) => {
    const running = run({ outcome: "running", finishedAt: null, listed: 40, ...counts });
    open("/index/runs", {
      ...answers,
      "/index": index({
        running,
        workingOn: [{ repository: shop, doing: "reading", since: ago(SECOND) }],
      }),
    });
    expect(await screen.findByText(progress)).toBeTruthy();
    const said = screen.queryByText(/^The code hosts list 40 repositories\./);
    if (what) expect(said!.textContent).toMatch(what);
    else expect(said).toBeNull();
  });

  it("tell how the last one ended, and which repositories it could not read", async () => {
    const { user } = open("/index/runs", {
      ...answers,
      "/index": index({ failing: 1, last: run({ outcome: "partly", failed: 1 }) }),
      "/index/job": {
        ...started,
        state: "ended",
        exitCode: 1,
        startedAt: "2026-03-01T10:00:00Z",
        endedAt: "2026-03-01T10:00:05Z",
      },
      "/index/runs": listed(
        run({ outcome: "partly", failed: 1, problem: "GitLab did not answer." }),
      ),
      "/index/repositories": listed(repository(shop, { state: "failed", failure: "No access." })),
    });
    expect(
      await screen.findByText(
        /^Not everything could be done\. It took 5 s, and the log says why\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("log")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show its log" }));
    expect(screen.getByRole("log")).toBeTruthy();
    expect(
      (await screen.findByText("GitLab did not answer.")).closest("tr")!.textContent,
    ).toContain("Not all done");
    expect(screen.getAllByText("No access.").length).toBeGreaterThan(0);
  });

  it("begin with an index that is not there yet", async () => {
    open("/index/runs", { ...answers, "/index": null });
    expect(await screen.findByRole("button", { name: "Start a run" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "All runs" })).toBeNull();
  });
});
