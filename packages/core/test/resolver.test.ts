import { describe, expect, it } from "vitest";
import { applyRepoConfirmation, buildRepoConfirmation, resolveRepo } from "../src/catalog/resolver";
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

const repos = [
  repo("PAY", "ledger-api", { aliases: ["ledger"] }),
  repo("PAY", "checkout-web"),
  repo("OPS", "ledger-api"),
  repo("OPS", "runbooks"),
];

describe("explicit repository selection", () => {
  it("accepts a catalog pair, qualified name, unique name, alias, or full slug", () => {
    expect(resolveRepo(repos, "ledger-api", "pay")).toBe(repos[0]);
    expect(resolveRepo(repos, "OPS/ledger-api")).toBe(repos[2]);
    expect(resolveRepo(repos, "runbooks")).toBe(repos[3]);
    expect(resolveRepo(repos, "ledger")).toBe(repos[0]);
    expect(resolveRepo(repos, "acme-pay/ledger-api")).toBe(repos[0]);
  });

  it("rejects ambiguous, mismatched, missing and partial selections", () => {
    expect(resolveRepo(repos, "ledger-api")).toBeNull();
    expect(resolveRepo(repos, "runbooks", "PAY")).toBeNull();
    expect(resolveRepo(repos, "ledger-api", "BAD")).toBeNull();
    expect(resolveRepo([repos[0]!], "")).toBeNull();
    expect(resolveRepo(repos, "In OPS/runbooks, fix a typo")).toBeNull();
    expect(resolveRepo(repos, "checkout web")).toBeNull();
    expect(resolveRepo([], "PAY/ledger-api")).toBeNull();
  });

  it("keeps the selected catalog pair when a different repo has a matching alias", () => {
    const collision = repo("PAY", "billing", { aliases: ["ledger-api"] });
    expect(resolveRepo([...repos, collision], "ledger-api", "PAY")).toBe(repos[0]);
  });

  it("checks saved question options against current access and accepts explicit replies", () => {
    const { details } = buildRepoConfirmation(repos, "Choose a repository.");
    expect(applyRepoConfirmation(details, { choice: "1" }, repos)).toBe(repos[0]);
    expect(applyRepoConfirmation(details, { text: "1" }, repos.slice(1))).toBeNull();
    expect(applyRepoConfirmation(details, { text: "OPS/runbooks" }, repos)).toBe(repos[3]);
    expect(applyRepoConfirmation(details, { text: "maybe runbooks?" }, repos)).toBeNull();
  });
});
