import { describe, expect, it } from "vitest";
import {
  applyRepoConfirmation,
  buildRepoConfirmation,
  rankLexical,
  resolveRepo,
  type Catalog,
} from "../src/catalog/resolver";
import type { Repo } from "../src/domain";

function repo(tlaKey: string, name: string, extra: Partial<Repo> = {}): Repo {
  return {
    id: `${tlaKey}-${name}`,
    tlaId: tlaKey,
    tlaKey,
    name,
    slug: `acme-${tlaKey.toLowerCase()}/${name}`,
    scmProvider: "gitlab",
    description: "",
    aliases: [],
    readOnly: false,
    ...extra,
  };
}

const catalog: Catalog = {
  repos: [
    repo("PAY", "ledger-api", {
      description: "Double-entry ledger service for payments",
      aliases: ["ledger"],
    }),
    repo("PAY", "checkout-web", { description: "Checkout frontend" }),
    repo("OPS", "ledger-api", { description: "Operational ledger exports" }),
    repo("OPS", "runbooks", { description: "Incident runbooks and on-call docs" }),
  ],
  tlaNames: new Map([
    ["PAY", "Payments"],
    ["OPS", "Operations"],
  ]),
};

describe("resolveRepo", () => {
  it("resolves explicit hints", async () => {
    const result = await resolveRepo(
      { prompt: "fix it", tlaHint: "pay", repoHint: "ledger-api" },
      catalog,
    );
    expect(result).toMatchObject({ kind: "resolved", repo: { id: "PAY-ledger-api" } });
  });

  it("resolves a TLA/repo hint given in one piece", async () => {
    const result = await resolveRepo({ prompt: "fix it", repoHint: "OPS/runbooks" }, catalog);
    expect(result).toMatchObject({ kind: "resolved", repo: { id: "OPS-runbooks" } });
  });

  it("asks when a repo hint is ambiguous across TLAs", async () => {
    const result = await resolveRepo({ prompt: "fix it", repoHint: "ledger-api" }, catalog);
    expect(result.kind).toBe("candidates");
    if (result.kind !== "candidates") return;
    expect(result.candidates.map((c) => c.repo.id).sort()).toEqual([
      "OPS-ledger-api",
      "PAY-ledger-api",
    ]);
  });

  it("resolves KEY/repo written in the text", async () => {
    const result = await resolveRepo(
      { prompt: "In PAY/checkout-web, add a loading spinner" },
      catalog,
    );
    expect(result).toMatchObject({ kind: "resolved", repo: { id: "PAY-checkout-web" } });
  });

  it("resolves a provider slug or URL in the text", async () => {
    const result = await resolveRepo(
      { prompt: "see https://gitlab.example.com/acme-ops/runbooks and add a paging section" },
      catalog,
    );
    expect(result).toMatchObject({ kind: "resolved", repo: { id: "OPS-runbooks" } });
  });

  it("resolves when the TLA and the repo are both named as words", async () => {
    const byKey = await resolveRepo(
      { prompt: "For PAY, the ledger needs a new endpoint" },
      catalog,
    );
    expect(byKey).toMatchObject({ kind: "resolved", repo: { id: "PAY-ledger-api" } });
    const byName = await resolveRepo(
      { prompt: "Update the Operations runbooks with the new pager" },
      catalog,
    );
    expect(byName).toMatchObject({ kind: "resolved", repo: { id: "OPS-runbooks" } });
  });

  it("does not treat a lower-case word as a TLA key", async () => {
    const result = await resolveRepo(
      { prompt: "we should pay attention to the ledger-api retry logic" },
      catalog,
    );
    expect(result.kind).toBe("candidates");
  });

  it("offers ranked candidates when only the repo is named", async () => {
    const result = await resolveRepo({ prompt: "add pagination to ledger-api" }, catalog);
    expect(result.kind).toBe("candidates");
    if (result.kind !== "candidates") return;
    expect(result.candidates.slice(0, 2).map((c) => c.repo.name)).toEqual([
      "ledger-api",
      "ledger-api",
    ]);
    expect(result.candidates.length).toBeLessThanOrEqual(4);
  });

  it("resolves a repo named on its own when only one repo has that name", async () => {
    const result = await resolveRepo({ prompt: "Add some more unit tests to runbooks" }, catalog);
    expect(result).toMatchObject({ kind: "resolved", repo: { id: "OPS-runbooks" } });
    const byAlias = await resolveRepo({ prompt: "the ledger needs retries" }, catalog);
    expect(byAlias).toMatchObject({ kind: "resolved", repo: { id: "PAY-ledger-api" } });
  });

  it("matches a repo name written with other separators", async () => {
    for (const prompt of [
      "tidy checkout web styles",
      "tidy CheckoutWeb styles",
      "tidy checkout_web",
    ]) {
      const result = await resolveRepo({ prompt }, catalog);
      expect(result).toMatchObject({ kind: "resolved", repo: { id: "PAY-checkout-web" } });
    }
  });

  it("goes with the model's pick when it is confident", async () => {
    const result = await resolveRepo(
      { prompt: "the pager page needs a section on escalation" },
      catalog,
      async (_p, repos) => [
        {
          repo: repos.find((r) => r.name === "runbooks")!,
          score: 1,
          reason: "on-call docs live here",
          confident: true,
        },
      ],
    );
    expect(result).toMatchObject({
      kind: "resolved",
      repo: { id: "OPS-runbooks" },
      reason: "on-call docs live here",
    });
  });

  it("asks when the model is not confident", async () => {
    const result = await resolveRepo({ prompt: "speed up the build" }, catalog, async (_p, repos) =>
      repos.slice(0, 2).map((repo) => ({ repo, score: 1, reason: "maybe" })),
    );
    expect(result.kind).toBe("candidates");
  });

  it("does not let a confident model override an explicit hint that missed", async () => {
    const result = await resolveRepo(
      { prompt: "fix it", repoHint: "ledger-api" },
      catalog,
      async (_p, repos) => [{ repo: repos[0]!, score: 1, reason: "x", confident: true }],
    );
    expect(result.kind).toBe("candidates");
  });

  it("starts in the only repository there is", async () => {
    const single: Catalog = { repos: [repo("WEB", "site")], tlaNames: new Map() };
    expect(await resolveRepo({ prompt: "fix the footer" }, single)).toMatchObject({
      kind: "resolved",
      repo: { id: "WEB-site" },
    });
  });

  it("still asks when the text names more than one repo", async () => {
    const result = await resolveRepo(
      { prompt: "move the checkout-web docs into runbooks" },
      catalog,
    );
    expect(result.kind).toBe("candidates");
  });

  it("does not resolve on a very short or filler-word repo name", async () => {
    const small: Catalog = {
      repos: [repo("WEB", "app"), repo("WEB", "code"), repo("WEB", "site-builder")],
      tlaNames: new Map(),
    };
    expect((await resolveRepo({ prompt: "fix the app crash" }, small)).kind).toBe("candidates");
    expect((await resolveRepo({ prompt: "clean up the code" }, small)).kind).toBe("candidates");
  });

  it("uses the model ranker when given, and falls back when it throws", async () => {
    const ranked = await resolveRepo(
      { prompt: "improve on-call docs" },
      catalog,
      async (_p, repos) => [
        { repo: repos.find((r) => r.name === "runbooks")!, score: 1, reason: "docs live here" },
      ],
    );
    expect(ranked.kind === "candidates" && ranked.candidates[0]?.reason).toBe("docs live here");

    const fallback = await resolveRepo(
      { prompt: "improve the incident pages" },
      catalog,
      async () => {
        throw new Error("model down");
      },
    );
    expect(fallback.kind === "candidates" && fallback.candidates[0]?.repo.name).toBe("runbooks");
  });

  it("narrows to a hinted TLA", async () => {
    const result = await resolveRepo({ prompt: "tidy the ledger", tlaHint: "OPS" }, catalog);
    expect(result.kind).toBe("candidates");
    if (result.kind !== "candidates") return;
    expect(result.candidates.every((c) => c.repo.tlaKey === "OPS")).toBe(true);
  });

  it("reports when the user can use nothing", async () => {
    const result = await resolveRepo({ prompt: "x" }, { repos: [], tlaNames: new Map() });
    expect(result.kind).toBe("none");
  });
});

describe("repo confirmation", () => {
  const candidates = rankLexical("add pagination to ledger-api", catalog).slice(0, 2);
  const confirmation = buildRepoConfirmation(candidates, "Not explicit.");

  it("renders numbered options", () => {
    expect(confirmation.options.map((o) => o.id)).toEqual(["1", "2"]);
    expect(confirmation.question).toContain("1. ");
  });

  it("accepts an option id, as choice or as text", () => {
    const first = confirmation.details.candidates[0]!;
    expect(applyRepoConfirmation(confirmation.details, { choice: "1" }, catalog)).toMatchObject({
      tlaKey: first.tla,
      name: first.repo,
    });
    expect(applyRepoConfirmation(confirmation.details, { text: " 2 " }, catalog)).not.toBeNull();
  });

  it("accepts a different repo typed as TLA/repo", () => {
    expect(
      applyRepoConfirmation(confirmation.details, { text: "OPS/runbooks" }, catalog),
    ).toMatchObject({
      id: "OPS-runbooks",
    });
  });

  it("returns null for something unknown", () => {
    expect(
      applyRepoConfirmation(confirmation.details, { text: "ZZZ/nothing" }, catalog),
    ).toBeNull();
  });
});
