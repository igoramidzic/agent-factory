import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { draftKey, EMPTY_DRAFT, readDraft, saveDraft, selectedRef } from "../src/lib/drafts";

const key = draftKey("/factory", "ada");
const repo = { slug: "demo/shop", ref: { tla: "WEB", repo: "shop" } };
const draft = { text: "Fix the checkout\nAdd a regression test.", repo };

describe("task drafts", () => {
  const entries = new Map<string, string>();
  beforeEach(() => {
    entries.clear();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => entries.get(key) ?? null,
        setItem: (key: string, value: string) => entries.set(key, value),
        removeItem: (key: string) => entries.delete(key),
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps a valid thinking level and model mode, dropping unreadable ones", () => {
    saveDraft(key, { ...EMPTY_DRAFT, model: "neon-2", effort: "high", pinned: true });
    expect(readDraft(key)).toEqual({
      ...EMPTY_DRAFT,
      model: "neon-2",
      effort: "high",
      pinned: true,
    });
    entries.set(key, JSON.stringify({ text: "", repo: null, effort: "extreme", pinned: "yes" }));
    expect(readDraft(key)).toEqual(EMPTY_DRAFT);
  });

  it("keeps the branch chosen for a repository, and drops an unreadable one", () => {
    const branched = { ...draft, repo: { ...repo, branch: "feature/cart" } };
    saveDraft(key, branched);
    expect(readDraft(key)).toEqual(branched);
    entries.set(key, JSON.stringify({ ...draft, repo: { ...repo, branch: "../other" } }));
    expect(readDraft(key)).toEqual(draft);
  });

  it("keeps a switched plan mode, on or off, and drops an unreadable one", () => {
    for (const planning of [true, false]) {
      saveDraft(key, { ...EMPTY_DRAFT, planning });
      expect(readDraft(key)).toEqual({ ...EMPTY_DRAFT, planning });
    }
    entries.set(key, JSON.stringify({ text: "", repo: null, planning: "yes" }));
    expect(readDraft(key)).toEqual(EMPTY_DRAFT);
    saveDraft(key, { ...EMPTY_DRAFT, planning: undefined });
    expect(entries.has(key)).toBe(false);
  });

  it("restores text and the explicit selection, isolated by deployment, account and task", () => {
    saveDraft(key, draft);
    const first = draftKey("/factory", "ada", "first");
    saveDraft(first, { text: "Please add a test", repo: null });
    expect(readDraft(key)).toEqual(draft);
    expect(readDraft(draftKey("/other", "ada"))).toEqual(EMPTY_DRAFT);
    expect(readDraft(draftKey("/factory", "eve"))).toEqual(EMPTY_DRAFT);
    expect(readDraft(draftKey("/factory", "ada", "second"))).toEqual(EMPTY_DRAFT);
    saveDraft(key, EMPTY_DRAFT);
    expect(entries.has(key)).toBe(false);
    expect(readDraft(first).text).toBe("Please add a test");
  });

  it("saves text without guessing a repo and a GitLab choice without text", () => {
    const promptOnly = { text: "Change WEB/shop", repo: null };
    saveDraft(key, promptOnly);
    expect(readDraft(key)).toEqual(promptOnly);
    const project = { text: "", repo: { slug: "group/project" } };
    saveDraft(key, project);
    expect(readDraft(key)).toEqual(project);
  });

  it("does not trust a malformed choice or require working local storage", () => {
    entries.set(key, JSON.stringify({ text: "Keep me", repo: { slug: "a/b", ref: false } }));
    expect(readDraft(key)).toEqual({ text: "Keep me", repo: null });
    entries.set(key, "not json");
    expect(readDraft(key)).toEqual(EMPTY_DRAFT);
    vi.stubGlobal("window", {});
    expect(() => saveDraft(key, draft)).not.toThrow();
    expect(readDraft(key)).toEqual(EMPTY_DRAFT);
  });

  it("rejects a saved name reused for a different project", () => {
    const catalog = {
      tlas: [
        {
          key: "WEB",
          name: "Web",
          description: "",
          repos: [{ name: "shop", slug: "other/shop", description: "", aliases: [] }],
        },
      ],
    };
    expect(selectedRef(repo, catalog)).toBeNull();
    expect(selectedRef({ slug: "other/shop" }, catalog)).toEqual(repo.ref);
    expect(selectedRef(repo, { tlas: [] })).toBeNull();
    const team = catalog.tlas[0]!;
    const renamed = { ...team, repos: [{ ...team.repos[0]!, slug: repo.slug, name: "demo-shop" }] };
    expect(selectedRef(repo, { tlas: [renamed] })).toEqual({ tla: "WEB", repo: "demo-shop" });
    expect(selectedRef(repo, { tlas: [team, { ...renamed, key: "OTHER" }] })).toBeNull();
    expect(
      selectedRef(repo, {
        tlas: [{ ...renamed, repos: [{ ...renamed.repos[0]!, slug: "DEMO/shop" }] }],
      }),
    ).toBeNull();
    expect(
      selectedRef(repo, { tlas: [{ ...renamed, repos: [...renamed.repos, ...renamed.repos] }] }),
    ).toBeNull();
  });
});
