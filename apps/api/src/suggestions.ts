import {
  checksRunning,
  projectSuggestionsSchema,
  requestName,
  requestSignals,
  signalEvidence,
  startSuggestionSchema,
  suggestForRequest,
  suggestionSources,
  traced,
  type Effort,
  type LanguageModel,
  type Project,
  type ProjectSuggestions,
  type Repo,
  type RequestActivity,
  type RequestWork,
} from "@af/core";
import type { PgStore, RepositoryWatch, WatchedRequest } from "@af/db";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HttpError } from "./errors";
import { idParams, parse, principalOf, userOf } from "./http";
import type { Launcher } from "./launch";
import type { RequestHost, RequestHosts } from "./request-hosts";
import type { Service } from "./service";
import type { TaskViews } from "./task-views";

/** How often to ask the database whether a repository is due. */
const TICK_MS = 15_000;
/** Less than a claim lasts, so a look never outlives its own. */
const LOOK_MS = 8 * 60_000;
const AT_ONCE = 2;
/** Someone with more open requests than this sees suggestions about the latest. */
const REQUESTS = 30;
/** Minutes to wait after a look that failed, or found nobody signed in. */
const PAUSE = 10;

export interface SuggestionWatcher {
  /** Looks now instead of at the next tick. */
  wake(): void;
  stop(): Promise<void>;
}

/**
 * Looks at the open requests of the projects people use, on a timer. The host's list says
 * which of them changed, only those are read, and the model is asked only about what is new
 * on them. The database hands out the work, so several services share it.
 */
export function startSuggestionWatcher(options: {
  store: Pick<PgStore, "suggestions">;
  hosts: RequestHosts;
  model: () => LanguageModel;
  effort?: Effort;
  minutes: number;
  /** Told what kind of failure it was, never the provider's own words. */
  warn: (failure: { step: "read" | "judge" | "store"; repoId?: string }) => void;
  tickMs?: number;
}): SuggestionWatcher {
  const { hosts, minutes, warn } = options;
  const store = options.store.suggestions;
  const stop = new AbortController();
  const active = new Set<Promise<void>>();
  let claiming = false;
  let again = false;

  /** False when the model did not say anything usable, so the request is judged again later. */
  async function judge(
    watch: RepositoryWatch,
    host: RequestHost,
    activity: RequestActivity,
    fingerprint: string,
    before: WatchedRequest | undefined,
    signal: AbortSignal,
  ): Promise<{ judged: boolean; held: boolean }> {
    const signals = requestSignals(activity);
    const fresh = signals.filter((entry) => !before?.seen.includes(entry));
    let suggestions: Awaited<ReturnType<typeof suggestForRequest>> = [];
    let judged = true;
    if (fresh.length) {
      const logs = fresh.some((entry) => entry.startsWith("checks:"))
        ? await host.logs(activity, signal)
        : [];
      const open = (before?.open ?? []).filter((entry) =>
        entry.signals.some((about) => signals.includes(about)),
      );
      try {
        suggestions = await traced(
          {
            name: "Look at an open request",
            type: "task",
            facts: {
              user: watch.userId,
              repository_id: watch.repoId,
              request: activity.number,
              provider: activity.provider,
              signals: fresh.length,
            },
          },
          async (span) => {
            const suggestions = await suggestForRequest(
              options.model(),
              activity,
              signalEvidence(activity, fresh, logs),
              open.map((entry) => entry.title),
              { signal, ...(options.effort && { effort: options.effort }) },
            );
            span.add({ output: () => suggestions, facts: { suggestions: suggestions.length } });
            return suggestions;
          },
        );
      } catch {
        if (signal.aborted) throw new Error("Stopped.");
        warn({ step: "judge", repoId: watch.repoId });
        judged = false;
      }
    }
    const held = await store.save(watch, {
      number: activity.number,
      title: activity.title,
      url: activity.url,
      provider: activity.provider,
      // The list looks the same once the last running check has finished.
      fingerprint: judged && !checksRunning(activity) ? fingerprint : null,
      signals,
      seen: judged ? signals : (before?.seen ?? []),
      suggestions: suggestions.map((entry) => ({
        ...entry,
        sources: suggestionSources(activity, entry.signals),
      })),
    });
    return { judged, held };
  }

  async function look(watch: RepositoryWatch): Promise<void> {
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(LOOK_MS)]);
    let open: number[] | undefined;
    let wait = PAUSE;
    try {
      const host = await hosts.open(watch.userId, watch.repoId);
      if (host) {
        const listed = (await host.own(signal)).slice(0, REQUESTS);
        const known = new Map((await store.known(watch)).map((entry) => [entry.number, entry]));
        const still: number[] = [];
        let complete = true;
        for (const { number, fingerprint } of listed) {
          signal.throwIfAborted();
          const before = known.get(number);
          still.push(number);
          // A thread can be resolved without the list saying so.
          if (before && before.fingerprint === fingerprint && !before.open.length) continue;
          const activity = await host.read(number, signal);
          if (activity?.state !== "open" || !activity.mine || !activity.sameRepo) {
            still.pop();
            continue;
          }
          const { judged, held } = await judge(watch, host, activity, fingerprint, before, signal);
          if (!held) return;
          complete &&= judged;
        }
        open = still;
        if (complete) wait = minutes;
      }
    } catch {
      if (!stop.signal.aborted) warn({ step: "read", repoId: watch.repoId });
    }
    // Stopped halfway: another service, or this one after its restart, goes on right away.
    await store.finish(watch, stop.signal.aborted ? 0 : wait, open);
  }

  async function drain(): Promise<void> {
    while (!stop.signal.aborted && active.size < AT_ONCE) {
      const watch = await store.claim();
      if (!watch) return;
      const job = look(watch)
        .catch(() => warn({ step: "store", repoId: watch.repoId }))
        .finally(() => {
          active.delete(job);
          wake();
        });
      active.add(job);
    }
  }

  let scanning: Promise<void> | undefined;
  function wake() {
    if (stop.signal.aborted) return;
    if (claiming) {
      again = true;
      return;
    }
    claiming = true;
    scanning = drain()
      .catch(() => warn({ step: "store" }))
      .finally(() => {
        claiming = false;
        if (again) {
          again = false;
          wake();
        }
      });
  }
  const timer = setInterval(wake, options.tickMs ?? TICK_MS);
  timer.unref();
  wake();
  return {
    wake,
    async stop() {
      stop.abort();
      clearInterval(timer);
      await scanning;
      await Promise.all(active);
    },
  };
}

/**
 * What the requester says by choosing a suggestion. It decides what the agent may do, so it is
 * made only of fixed words: the title and reason come from a model that read other people's
 * comments. Those are shown with the message, and given to the agent, as what they are.
 * With `push` a fix goes to the request as soon as it is done. Without, a button waits.
 */
export function suggestionPrompt(
  work: Pick<RequestWork, "provider" | "number" | "action" | "signals">,
  push: boolean,
) {
  const name = requestName(work);
  const checks = work.signals.some((signal) => signal.startsWith("checks:"));
  const comments = work.signals.filter((signal) => !signal.startsWith("checks:")).length;
  const review = `the review comment${comments === 1 ? "" : "s"}`;
  if (work.action === "reply")
    return `Look into the comment on ${name} and draft a reply for me to confirm.`;
  const fix = checks ? "Fix the failing checks" : "Address " + review;
  const both = checks && comments ? " and address " + review : "";
  return `${fix}${both} on ${name}${push ? ", then push the fix to it" : ""}.`;
}

const oneParams = idParams.extend({ suggestion: z.uuid() });

/** What the open requests of a project's repositories need, for the person who opened them. */
export function registerSuggestions(
  api: FastifyInstance,
  service: Service,
  { hosts, wake }: { hosts: RequestHosts; wake: () => void },
  launcher: Launcher,
  views: TaskViews,
) {
  const { store, chat, submitPublication } = service;
  const gone = () =>
    new HttpError(404, "not_found", "This suggestion is no longer there. Refresh the list.");
  /** Whether a chat may push without a button once its requester asked for that. */
  const pushes = (provider: RequestWork["provider"]) =>
    !!submitPublication && !!chat?.autoPublish && chat.publishes.includes(provider);

  async function projectOf(user: string, id: string) {
    const project = await store.project(user, id);
    if (!project) throw new HttpError(404, "not_found", "No such project.");
    return project;
  }
  const inProject = (project: Project, catalog: Repo[]) =>
    project.repositories.flatMap(
      ({ tla, repo }) => catalog.find((entry) => entry.tlaKey === tla && entry.name === repo) ?? [],
    );
  const ids = (repos: Repo[]) => repos.filter((repo) => hosts.covers(repo)).map((repo) => repo.id);

  api.get("/projects/:id/suggestions", async (request): Promise<ProjectSuggestions> => {
    const user = userOf(request);
    const project = await projectOf(user, parse(idParams, request.params).id);
    const [catalog, projects] = await Promise.all([
      store.listReposForUser(user),
      store.projects(user),
    ]);
    const shown = ids(inProject(project, catalog));
    // The project on screen goes first. The person's other projects are looked at too, so
    // their suggestions are there when they switch.
    const due = await store.suggestions.view(user, shown);
    const others = projects.flatMap((entry) => ids(inProject(entry, catalog)));
    const more = await store.suggestions.view(
      user,
      others.filter((id) => !shown.includes(id)),
    );
    if (due || more) wake();
    return projectSuggestionsSchema.parse(await store.suggestions.list(user, shown));
  });

  const one = "/projects/:id/suggestions/:suggestion";
  api.delete(one, async (request) => {
    const user = userOf(request);
    const { id, suggestion } = parse(oneParams, request.params);
    await projectOf(user, id);
    if (!(await store.suggestions.dismiss(user, suggestion))) throw gone();
    return { ok: true };
  });

  api.post(one + "/chat", async (request, reply) => {
    const principal = principalOf(request);
    const user = principal.userId;
    const { id, suggestion: wanted } = parse(oneParams, request.params);
    const input = parse(startSuggestionSchema, request.body);
    const project = await projectOf(user, id);
    const suggestion = await store.suggestions.find(user, wanted);
    if (!suggestion) throw gone();
    if (suggestion.taskId) {
      const task = await store.getTaskForUser(suggestion.taskId, user);
      if (!task) throw new HttpError(404, "not_found", "No such task.");
      return views.detail(task);
    }
    const repos = inProject(project, await store.listReposForUser(user));
    const repo = repos.find((entry) => entry.id === suggestion.repoId);
    if (!repo || !hosts.covers(repo)) throw gone();
    // The list can be minutes old. The chat's first turn reads the request again and says so
    // when there is nothing left to do, so that nobody waits for the host to see the chat.
    const {
      provider,
      number,
      url,
      action,
      signals,
      title,
      reason,
      sources,
      reply: text,
    } = suggestion;
    const work: RequestWork = {
      repoId: repo.id,
      provider,
      number,
      url,
      action,
      signals,
      title,
      reason,
      sources,
      ...(text && { reply: text }),
    };
    const { task, created } = await launcher.startSuggested(principal, {
      suggestion,
      project,
      repo,
      others: repos.filter((entry) => entry !== repo),
      work,
      prompt: suggestionPrompt(work, pushes(provider)),
      input,
    });
    return reply.status(created ? 201 : 200).send(task);
  });
}
