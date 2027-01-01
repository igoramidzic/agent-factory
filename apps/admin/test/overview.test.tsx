// @vitest-environment jsdom
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  ago,
  app,
  common,
  HOUR,
  index,
  listed,
  missing,
  overview,
  repository,
  run,
  shop,
} from "./answers";
import { chatRef, latestChats } from "./chat-answers";
import { latestReviews } from "./evaluation-answers";
import { Failure, open, said, section, silence, where } from "./open";

const things = () => section(/^(One thing|\d+ things) needs? a look$/).getAllByRole("link");

describe("the overview", () => {
  it("says that all is well, with a few numbers of each part", async () => {
    open("/");
    expect(await screen.findByRole("heading", { name: "Everything is all right" })).toBeTruthy();
    expect(screen.getByText("Up to date as of").parentElement!.textContent).toContain("3 h ago");
    expect(screen.getByText("Reviewed in 24 hours").parentElement!.textContent).toMatch(/4$/);
    // It took two and a half minutes.
    expect(screen.getByText("From push to review").parentElement!.textContent).toMatch(/3\smin$/);
    expect(screen.getByText("Answers in 24 hours").parentElement!.textContent).toContain("39");
    expect(screen.queryByRole("list", { name: /^What needs a look in/ })).toBeNull();
    expect(document.title).toBe("Overview · Agent Factory admin");
  });

  it("puts what needs a look first, each with the page that explains it", async () => {
    const now = overview();
    Object.assign(now.index.data!, { failing: 3, last: run({ outcome: "lost" }) });
    Object.assign(now.reviews.data!, {
      service: { running: false, lookedAt: ago(1.5 * HOUR) },
      stages: { ...now.reviews.data!.stages, ready: 2 },
    });
    open("/", { "/overview": now });
    await screen.findByRole("heading", { name: "3 things need a look" });
    // What does not work comes before what is only worth a look.
    expect(things().map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["The last run of the codebase index was cut off", "/index/runs"],
      ["Auto review is not running", "/reviews/queue"],
      ["3 repositories could not be read", "/index/repositories?state=failed"],
    ]);
    expect(screen.getByText(/2 requests are in line/)).toBeTruthy();
    // The navigation says it in a few words below each part, although the parts are closed.
    const [pages] = screen.getAllByRole("navigation", { name: "Pages" });
    const below = (part: string) =>
      within(within(pages!).getByRole("list", { name: `What needs a look in ${part}` }))
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]);
    expect(below("Codebase index")).toEqual([
      ["Last run was cut off", "/index/runs"],
      ["3 repositories not read", "/index/repositories?state=failed"],
    ]);
    expect(below("Auto review")).toEqual([["Not running", "/reviews/queue"]]);
    expect(within(pages!).queryByRole("list", { name: "What needs a look in Chats" })).toBeNull();
  });

  it("says on the page that the navigation leads to what is wrong there", async () => {
    const now = overview();
    now.chats.data!.day = { ended: 40, failed: 20, people: 3 };
    const { user } = open("/", { "/overview": now, "/chats/failures": () => silence() });
    await user.click((await screen.findAllByRole("link", { name: /More answers fail$/ }))[0]!);
    expect(where()).toMatch(/^\/chats\/failures/);
    expect(
      await screen.findByRole("heading", { name: "More answers fail than usual" }),
    ).toBeTruthy();
    expect(screen.getByText(/20 answers of 40 in the last 24 hours/)).toBeTruthy();
  });

  it("says how each part begins when nothing has run", async () => {
    open("/", { "/overview": { index: missing, reviews: missing, chats: missing } });
    expect(
      await screen.findByRole("heading", { name: "Nothing has run with this database yet" }),
    ).toBeTruthy();
    for (const command of ["pnpm codebase-index", "pnpm auto-review", "pnpm admin migrate"])
      expect(screen.getByText(command)).toBeTruthy();
    expect(screen.getByText(/If you did not mean factory on db\.example\.test/)).toBeTruthy();
  });

  it("gives no command in a deployment, where nobody can run one", async () => {
    const none = { index: missing, reviews: missing, chats: missing };
    open("/", { "/app": { ...app, deployed: true }, "/overview": none });
    expect((await screen.findAllByText(/It makes its tables/)).length).toBe(3);
    expect(screen.queryByText(/^pnpm |in \.env/)).toBeNull();
  });

  it("does not worry about a part that is not set up", async () => {
    open("/", { "/overview": { ...overview(), reviews: missing } });
    expect(await screen.findByRole("heading", { name: "All that is set up works" })).toBeTruthy();
    expect(screen.getByText("Auto review has never run with this database")).toBeTruthy();
  });

  it("names a database that does not answer once, and not for each part", async () => {
    const gone = { data: null, problem: "unreachable", said: "connect ECONNREFUSED" } as const;
    open("/", { "/overview": { index: gone, reviews: gone, chats: gone } });
    await screen.findByRole("heading", { name: "One thing needs a look" });
    expect(things().map(({ textContent }) => textContent)).toEqual([
      "The database does not answer",
    ]);
    const main = within(screen.getByRole("main"));
    expect(main.getAllByText("Cannot be read").length).toBe(3);
  });
});

describe("whether the latest changes were evaluated", () => {
  const title = "Were the latest changes evaluated?";

  it("stands on the overview for both evaluators, each with what to do next", async () => {
    const { user } = open("/", {
      "/evaluations/latest": latestReviews({
        state: "changed",
        evaluation: null,
        report: null,
        before: "r1",
        changes: [
          { change: "changed", kind: "prompt", name: "Names", lines: { added: 3, removed: 1 } },
        ],
      }),
    });
    await screen.findByRole("heading", { name: /^The latest instructions/ });
    await screen.findByRole("heading", { name: /^The latest changes to the chats/ });
    const [reviews, chats] = section(title)
      .getAllByRole("listitem")
      .map((one) => within(one));
    expect(reviews!.getByRole("heading").textContent).toBe(
      "The latest instructions of auto review have not been evaluated yet",
    );
    expect(reviews!.getByRole("link", { name: "Evaluate them" }).getAttribute("href")).toBe(
      "/reviews/evaluations/new",
    );
    expect(reviews!.queryByRole("listitem")).toBeNull();
    await user.click(reviews!.getByRole("button", { name: "What changed" }));
    expect(said(reviews!.getByRole("listitem"))).toContain("Names");
    expect(chats!.getByRole("heading").textContent).toBe(
      "The latest changes to the chats have been evaluated",
    );
    expect(chats!.getByRole("link", { name: "Open the report" }).getAttribute("href")).toBe(
      "/chats/evaluations/reports/p1",
    );
  });

  it("names a dozen changes and counts the others", async () => {
    const commits = Array.from({ length: 15 }, (_, at) => ({
      id: `${at}`.padStart(40, "a"),
      subject: `Change ${at}`,
      at: ago(HOUR),
    }));
    const { user } = open("/", {
      "/chat-evaluations/latest": latestChats({
        state: "changed",
        evaluation: null,
        report: null,
        before: chatRef(),
        commits,
      }),
    });
    await user.click(await screen.findByRole("button", { name: "What changed" }));
    expect(screen.getByText(/^Change 11/)).toBeTruthy();
    expect(screen.queryByText(/^Change 12/)).toBeNull();
    expect(screen.getByText("and 3 more changes")).toBeTruthy();
  });

  it("only tells of the evaluators that are there", async () => {
    const { asked } = open("/", {
      "/app": { ...app, evaluator: false },
      "/evaluations/latest": new Failure(503, {
        message: "no tables",
        area: "reviews",
        problem: "missing",
      }),
    });
    await screen.findByRole("heading", { name: "Everything is all right" });
    await waitFor(() => expect(asked("/evaluations/latest")).toHaveLength(1));
    expect(screen.queryByRole("heading", { name: title })).toBeNull();
    expect(asked("/chat-evaluations/latest")).toEqual([]);
  });
});

describe("the way through the app", () => {
  const pages = () => within(screen.getAllByRole("navigation", { name: "Pages" })[0]!);
  const crumbs = () =>
    within(screen.getByRole("navigation", { name: "Breadcrumbs" }))
      .getAllByRole("listitem")
      .map(({ textContent }) => textContent)
      .filter(Boolean);

  const INDEX = {
    "/index/runs": listed(run()),
    "/index": index(),
    "/index/plan": null,
  };
  const group = (name: string) => pages().getByRole("button", { name });
  const link = (name: string) => pages().queryByRole("link", { name });
  const names = () =>
    pages()
      .getAllByRole("link")
      .map(({ textContent }) => textContent.trim());

  it("has three parts with their pages, and where one is above each of them", async () => {
    const { user } = open("/index", INDEX);
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeTruthy();
    expect(document.title).toBe("Codebase index · Agent Factory admin");
    // The name of a part is no page, so its first page is an overview of it.
    const mine = within(pages().getByRole("list", { name: "Codebase index" }));
    expect(mine.getAllByRole("link").map(({ textContent }) => textContent)).toEqual([
      "Overview",
      "Repositories",
      "Names",
      "What a chat gets",
      "Runs",
      "Settings",
    ]);
    expect(mine.getByRole("link", { current: "page" }).textContent).toBe("Overview");
    expect(crumbs()).toEqual(["Codebase index", "Overview"]);
    const way = () => within(screen.getByRole("navigation", { name: "Breadcrumbs" }));
    // The part leads to where somebody already is, so it leads nowhere.
    expect(way().queryByRole("link")).toBeNull();
    await user.click(link("Runs")!);
    await waitFor(() => expect(crumbs()).toEqual(["Codebase index", "Runs"]));
    // The last of them is the title, which the page does not say again.
    const title = screen.getByRole("heading", { level: 1 });
    expect([title.textContent, title.closest("li")!.getAttribute("aria-current")]).toEqual([
      "Runs",
      "page",
    ]);
    const page = within(screen.getByRole("main"));
    expect(page.getAllByText("Runs").map((element) => title.contains(element))).toEqual([true]);
    await user.click(way().getByRole("link", { name: "Codebase index" }));
    expect(where()).toBe("/index");
  });

  it("opens and closes a group by its whole row, which leads nowhere", async () => {
    const { user } = open("/");
    await screen.findAllByRole("navigation", { name: "Pages" });
    expect(names()).toEqual(["Overview"]);
    expect(pages().getAllByRole("button", { expanded: false })).toHaveLength(3);
    await user.click(group("Auto review"));
    expect(where()).toBe("/");
    expect(names()).toHaveLength(10);
    // The evaluator is a group in it, and stays closed until somebody needs it.
    expect(link("Evaluations")).toBeNull();
    await user.click(group("Evaluator"));
    const evaluator = within(pages().getByRole("list", { name: "Evaluator" }));
    expect(evaluator.getAllByRole("link").map(({ textContent }) => textContent)).toEqual([
      "Evaluations",
      "Reports",
      "Models",
      "Instructions",
      "Test pull requests",
      "Grading",
    ]);
    expect(localStorage.getItem("admin-navigation")).toBe(
      '{"reviews":true,"reviews/evaluator":true}',
    );
    await user.click(group("Auto review"));
    expect(names()).toEqual(["Overview"]);
  });

  it("only opens the part that somebody goes to, and leaves it open after that", async () => {
    const { user } = open("/", INDEX);
    const cards = within(screen.getByRole("main"));
    await user.click(await cards.findByRole("link", { name: "Codebase index" }));
    expect(group("Codebase index").ariaExpanded).toBe("true");
    expect(group("Auto review").ariaExpanded).toBe("false");
    await user.click(screen.getAllByRole("link", { name: /^Agent Factory/ })[0]!);
    expect(where()).toBe("/");
    expect(group("Codebase index").ariaExpanded).toBe("true");
    // Nobody chose that, so it is not kept for the next time.
    expect(localStorage.getItem("admin-navigation")).toBeNull();
  });

  it("keeps what somebody opened or closed, and shows a page again to whoever goes there", async () => {
    localStorage.setItem("admin-navigation", '{"chats":true,"index":"odd"}');
    const { user } = open("/index/runs", INDEX);
    await screen.findByRole("heading", { level: 1, name: "Runs" });
    // As somebody left it the last time.
    expect(group("Chats").ariaExpanded).toBe("true");
    expect(link("Activity")).toBeTruthy();
    await user.click(group("Codebase index"));
    expect(link("Runs")).toBeNull();
    // Its part stands for the page that is hidden now.
    expect(group("Codebase index").getAttribute("aria-current")).toBe("true");
    expect(localStorage.getItem("admin-navigation")).toBe('{"chats":true,"index":false}');

    // Something else than the navigation leads there.
    await user.click(screen.getAllByRole("link", { name: /^Agent Factory/ })[0]!);
    expect(group("Codebase index").getAttribute("aria-current")).toBeNull();
    expect(group("Codebase index").ariaExpanded).toBe("false");
    const cards = within(screen.getByRole("main"));
    await user.click(await cards.findByRole("link", { name: "Codebase index" }));
    expect(group("Codebase index").ariaExpanded).toBe("true");
  });

  it("has no evaluator of the chats where they cannot be evaluated", async () => {
    const { user } = open("/", { "/app": { ...app, evaluator: false } });
    await screen.findByRole("heading", { name: "Everything is all right" });
    await user.click(group("Chats"));
    expect(names()).toEqual(["Overview", "Overview", "Activity", "Usage", "Failures"]);
    expect(pages().queryByRole("button", { name: "Evaluator" })).toBeNull();
  });
});

describe("the app around the pages", () => {
  it("says that the server is gone, keeps what it knows, and goes on once it is back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    let alive = true;
    open("/", { "/overview": () => (alive ? overview() : silence()) });
    await screen.findByRole("heading", { name: "Everything is all right" });
    alive = false;
    // It asks every ten seconds, and tries once more before it says so.
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    expect(screen.getByRole("alert").textContent).toMatch(
      /The admin app does not answer\. Is it still running\? What you see is from \d\d:/,
    );
    expect(screen.getByRole("heading", { name: "Everything is all right" })).toBeTruthy();
    alive = true;
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    expect(screen.getByRole("alert").textContent).toBe("");
  });

  it("has a page for an address that leads nowhere", async () => {
    open("/nowhere");
    expect(await screen.findByRole("heading", { name: "There is no such page" })).toBeTruthy();
  });

  it("jumps to a page, a repository or a name by typing", async () => {
    const { user, asked } = open("/", {
      "/index/find": {
        repositories: [shop],
        names: [
          {
            kind: "package",
            key: "com.acme:shop-api",
            name: "com.acme:shop-api",
            versions: 1,
            repositories: 4,
            one: null,
          },
        ],
      },
      "/index/name": new Failure(404, { message: "There is no such name." }),
    });
    await user.keyboard("{Control>}k{/Control}");
    const box = await screen.findByRole("combobox", { name: "Go to a page, repository or name" });
    await user.type(box, "queue");
    expect(screen.getByRole("option", { name: /^Queue\s*Auto review$/ })).toBeTruthy();
    await user.clear(box);
    await user.type(box, "evaluator reports");
    expect(screen.getAllByRole("option").map(said)).toEqual([
      "ReportsAuto review › Evaluator",
      "ReportsChats › Evaluator",
    ]);
    await user.clear(box);
    await user.type(box, "shop");
    const option = await screen.findByRole("option", { name: /com\.acme:shop-api/ });
    expect(asked("/index/find").at(-1)!.query).toEqual({ text: "shop" });
    expect(option.textContent).toContain("in 4 repositories");
    // The repository is first, and the arrow goes on to the name.
    expect(screen.getAllByRole("option")[0]!.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(where()).toBe("/index/name?kind=package&key=com.acme%3Ashop-api");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(await screen.findByText("There is no such name.")).toBeTruthy();
  });

  it("opens and closes the palette with a key", async () => {
    const { user } = open("/", { "/index/find": { repositories: [], names: [] } });
    await screen.findByRole("heading", { name: "Everything is all right" });
    await user.keyboard("{Meta>}k{/Meta}");
    expect(await screen.findByRole("dialog")).toBeTruthy();
    await user.keyboard("{Control>}k{/Control}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the theme that was chosen", async () => {
    localStorage.setItem("theme", "nord");
    const { user } = open("/");
    await user.click((await screen.findAllByRole("button", { name: "Dark" }))[0]!);
    expect(document.documentElement.className).toBe("dark");
    // The chats keep theirs in the same browser, and have more of them.
    expect(localStorage.getItem("admin-theme")).toBe("dark");
    expect(localStorage.getItem("theme")).toBe("nord");
    await user.click(screen.getAllByRole("button", { name: "As the system" })[0]!);
    expect(document.documentElement.className).toBe("light");
  });

  it("opens its menu where there is no room for it", async () => {
    const { user } = open("/", {
      "/index/repositories": listed(repository(common)),
      "/index/filters": { groups: [], languages: [] },
      "/index": index(),
    });
    await user.click(await screen.findByRole("button", { name: "Open the menu" }));
    const menu = screen.getByRole("dialog", { name: "Menu" });
    await user.click(within(menu).getByRole("button", { name: "Codebase index" }));
    await user.click(within(menu).getByRole("link", { name: "Repositories" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByRole("link", { name: "acme/common" })).toBeTruthy();
    expect(where()).toBe("/index/repositories");
  });
});

describe("a part that cannot be read", () => {
  it("says so once on its page, with what to do", async () => {
    const forbidden = { data: null, problem: "forbidden", said: "permission denied" } as const;
    const failure = new Failure(503, {
      message: "permission denied",
      area: "reviews",
      problem: "forbidden",
    });
    const { user } = open("/reviews/findings", {
      "/overview": { ...overview(), reviews: forbidden },
      "/reviews/findings": failure,
    });
    expect(
      await screen.findByRole("heading", {
        name: "The database user may not read the tables of auto review",
      }),
    ).toBeTruthy();
    expect(screen.getByText(/GRANT USAGE ON SCHEMA auto_review TO "<user>"/)).toBeTruthy();
    expect(screen.getByText("permission denied")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Copy the command" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(await navigator.clipboard.readText()).toContain("GRANT USAGE ON SCHEMA auto_review");
  });

  it("can be tried again", async () => {
    let answers = false;
    const { user } = open("/reviews/queue", {
      "/reviews/queue": () =>
        answers
          ? { service: { running: false, lookedAt: null }, rows: [], stages: {}, day: {} }
          : new Failure(503, { message: "timeout", area: "reviews", problem: "slow" }),
    });
    await screen.findByRole("heading", { name: "The database took too long to answer" });
    answers = true;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("heading", { name: "Auto review watches nothing yet" }),
    ).toBeTruthy();
  });
});
