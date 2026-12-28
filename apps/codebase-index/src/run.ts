/**
 * One run of the job: lists the repositories, reads those that changed and sums them up. A run
 * that is cut off leaves nothing half done, and the next one goes on where it ended.
 */

import {
  ANALYSIS_VERSION,
  STOPPED,
  type ClaimedRepository,
  type IndexStore,
  type Provider,
  type RunCounts,
} from "@af/codebase-index";
import { leftOut, listedNames, type LanguageModel } from "@af/core";
import { choosePaths, createAnalysis, isRead, MOST_BYTES } from "./analysis/repository";
import { fetchCommit } from "./commit";
import type { RepositoryHost } from "./hosts";
import { summarize, summaryKey } from "./summary";

/** Well within the time after which another run takes over what this one holds. */
const RENEW_MS = 60_000;
/** How often a run says how far it is: in its row, and in the log. */
const PROGRESS_MS = { row: 10_000, log: 60_000 };
/** So many repositories or model calls that fail before one succeeds are no accident. */
const HOPELESS = { repositories: 10, calls: 5 };

export type Log = (
  severity: "INFO" | "WARNING" | "ERROR",
  message: string,
  fields?: object,
) => void;

export interface RunOptions {
  store: IndexStore;
  hosts: Record<Provider, RepositoryHost>;
  /** Repositories that are read at the same time. */
  atOnce: number;
  /** Sums up what was read. Without one, repositories are found by their own words alone. */
  model?: LanguageModel;
  /** Reads everything again that was read before this moment, and forgets what was known of it. */
  resetBefore?: Date;
  log: Log;
  /** Ends when the platform wants the job to. */
  signal: AbortSignal;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Does the same several times at once, until each says that there is nothing left. */
const together = (count: number, work: () => Promise<boolean>) =>
  Promise.all(
    Array.from({ length: count }, async () => {
      while (await work());
    }),
  );

/** Whether everything that the run had to do was done, or is at least on its way. */
export async function runOnce(options: RunOptions): Promise<boolean> {
  const { store, atOnce, log, signal } = options;
  const run = await store.startRun();
  const counts: RunCounts = {
    listed: 0,
    read: 0,
    failed: 0,
    removed: 0,
    summarized: 0,
    problem: null,
  };
  const problems: string[] = [];
  /** Those that could not be read so far. Each is tried again after all the others. */
  const failing = new Set<string>();
  let tries = 0;
  /** Why the last of them could not be read. */
  let reason = "";
  let tokens = 0;
  const progress = [
    setInterval(() => log("INFO", "Reading repositories", counts), PROGRESS_MS.log),
    setInterval(() => {
      void store
        .saveRun(run.id, ANALYSIS_VERSION, counts, { finished: false })
        .catch(() => undefined);
    }, PROGRESS_MS.row),
  ];
  try {
    for (const host of Object.values(options.hosts)) await list(host);
    if (options.resetBefore && !signal.aborted) await reset(options.resetBefore);
    await together(atOnce, read);
    // A few that cannot be read are no reason to run again. Many are, or all that there are.
    const most = Math.min(HOPELESS.repositories, counts.listed);
    if (!signal.aborted && !counts.read && counts.failed && counts.failed >= most)
      problems.push("No repository could be read: " + reason);
    if (options.model) await together(atOnce, sumUp(options.model));
    if (!signal.aborted) await store.tidy();
  } catch (error) {
    problems.push(messageOf(error));
  } finally {
    for (const timer of progress) clearInterval(timer);
  }
  if (signal.aborted) problems.unshift(STOPPED);
  counts.problem = problems.join("\n").slice(0, 2000) || null;
  const waiting = await store.saveRun(run.id, ANALYSIS_VERSION, counts, { finished: true });
  const ok = !problems.length;
  const end = !ok
    ? "The codebase index is not done"
    : waiting
      ? "The codebase index is up to date, except for some repositories"
      : "The codebase index is up to date";
  log(ok ? "INFO" : "ERROR", end, {
    ...counts,
    waiting,
    tokens,
    seconds: Math.round((Date.now() - run.at.getTime()) / 1000),
  });
  return ok;

  /** Takes over what the host lists now. What is gone from there is forgotten here. */
  async function list(host: RepositoryHost) {
    let complete = true;
    for (const name of listedNames(host.scopes))
      try {
        let found = 0;
        for await (const page of host.list(name, signal)) {
          found += page.length;
          const wanted = page.filter(
            ({ slug, archived }) => !archived && !leftOut(host.scopes, slug),
          );
          if (wanted.length) await store.saveListed(wanted);
          counts.listed += wanted.length;
        }
        // An account that has lost its rights sees the group all the same, with nothing in it.
        if (!found) throw new Error("It has no repository whose code the account can read.");
      } catch (error) {
        // Its repositories stay as they are.
        complete = false;
        if (signal.aborted) return;
        problems.push(`${name}: ${messageOf(error)}`);
        log("ERROR", "Could not list repositories", { name, reason: messageOf(error) });
      }
    if (complete) counts.removed += await store.removeUnlisted(host.provider, run.at);
  }

  /** Only once all hosts have answered: what cannot be read again must not be lost. */
  async function reset(before: Date) {
    if (problems.length) {
      problems.push("The index was not reset, because not everything could be listed.");
      return;
    }
    const forgotten = await store.forgetReadBefore(before);
    log("INFO", "Reset the index", { repositories: forgotten, readBefore: before });
  }

  async function read() {
    // Hosts lock out an account that keeps knocking with a token that does not fit.
    const hopeless = !counts.read && tries >= HOPELESS.repositories;
    const repository = signal.aborted || hopeless ? null : await store.claim(ANALYSIS_VERSION);
    if (!repository) return false;
    try {
      if (await readRepository(repository)) counts.read++;
      failing.delete(repository.id);
    } catch (error) {
      if (signal.aborted) {
        await store.release(repository);
        return false;
      }
      failing.add(repository.id);
      tries++;
      reason = messageOf(error);
      log("WARNING", "Could not read a repository", { repository: repository.slug, reason });
      await store.fail(repository, reason);
    } finally {
      counts.failed = failing.size;
    }
    return true;
  }

  /** False: another run has taken it over. */
  async function readRepository(repository: ClaimedRepository): Promise<boolean> {
    const lost = new AbortController();
    const renewal = setInterval(() => {
      void store.renew(repository).then(
        (held) => held || lost.abort(),
        () => undefined,
      );
    }, RENEW_MS);
    const held = AbortSignal.any([signal, lost.signal]);
    try {
      const commit = await fetchCommit(options.hosts[repository.provider].remote(repository.slug), {
        mostBytes: MOST_BYTES,
        signal: held,
      });
      try {
        if (commit.sha === repository.sha && repository.version === ANALYSIS_VERSION) {
          await store.keep(repository);
          return true;
        }
        const paths = choosePaths([...commit.files.keys()]);
        const analysis = createAnalysis(repository.slug);
        for await (const { path, text } of commit.texts(paths.filter(isRead)))
          try {
            analysis.add(path, text);
          } catch (error) {
            // One file that no reader was made for must not cost all the others.
            analysis.add(path);
            const about = { repository: repository.slug, path, reason: messageOf(error) };
            log("WARNING", "Could not read a file", about);
          }
        for (const path of paths) if (!isRead(path)) analysis.add(path);
        return await store.save(
          repository,
          { sha: commit.sha, version: ANALYSIS_VERSION },
          analysis.finish(commit.files.size),
        );
      } finally {
        await commit.remove();
      }
    } catch (error) {
      if (lost.signal.aborted) return false;
      throw error;
    } finally {
      clearInterval(renewal);
    }
  }

  function sumUp(model: LanguageModel) {
    let failed = 0;
    return async () => {
      if (signal.aborted || failed >= HOPELESS.calls) return false;
      const repository = await store.claimSummary();
      if (!repository) return false;
      const key = summaryKey(repository);
      if (key === repository.summaryKey) {
        await store.saveSummary(repository);
        return true;
      }
      try {
        const summary = await summarize(model, repository, signal);
        tokens += summary.tokens;
        await store.saveSummary(repository, { text: summary.text, key });
        counts.summarized++;
        failed = 0;
      } catch (error) {
        if (signal.aborted) {
          await store.release(repository);
          return false;
        }
        const reason = messageOf(error);
        log("WARNING", "Could not sum up a repository", { repository: repository.slug, reason });
        if (++failed === HOPELESS.calls) problems.push("No summaries: " + reason);
      }
      return true;
    };
  }
}
