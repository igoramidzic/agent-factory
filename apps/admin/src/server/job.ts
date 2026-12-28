/** The job that reads the repositories, in a process of its own as `pnpm codebase-index` runs it. */

import { fileURLToPath } from "node:url";
import {
  covered,
  envSchema,
  GITHUB_SCOPE,
  GITLAB_SCOPE,
  namesNothing,
  scopes,
  type RepositoryChoice,
  type Scopes,
} from "@af/core";
import { effectOn, Refused, type ChoiceArea, type Indexed } from "@af/admin-api";
import { ANALYSIS_VERSION } from "@af/codebase-index";
import { z } from "zod";
import {
  databaseEnv,
  Process,
  sourceOf,
  type Env,
  type ProcessOptions,
  type ProcessView,
} from "./process";
import type { Settings } from "./settings";

const folder = fileURLToPath(new URL("../../../codebase-index", import.meta.url));

/** The settings of the job that say what a run does. The job itself reads them once more. */
const schema = envSchema.pick({ AF_SCM_GITLAB_URL: true }).extend({
  AF_CODEBASE_INDEX_GITLAB: scopes(GITLAB_SCOPE),
  AF_CODEBASE_INDEX_GITLAB_TOKEN: z.string().optional(),
  AF_CODEBASE_INDEX_GITHUB: scopes(GITHUB_SCOPE),
  AF_CODEBASE_INDEX_MODEL: z.string().optional(),
  AF_CODEBASE_INDEX_MAX: z.coerce.number().int().min(1).max(32).default(4),
});

/** What a run would do with the settings as they are now. */
export interface JobPlan {
  /**
   * Why it cannot start. `nothing`: no repository is chosen. `token`: some are on GitLab, and there
   * is no token to read them with. `invalid`: one of them cannot be read, and `said` tells which.
   */
  problem: "nothing" | "token" | "invalid" | null;
  said: string | null;
  /** Whether somebody picked these in the app. Otherwise the settings name them. */
  picked: boolean;
  gitlab: Scopes & { url: string };
  github: Scopes;
  /** Sums up what it reads. Null: no model is called. */
  model: string | null;
  atOnce: number;
  /**
   * Repositories of the index that are chosen, and those of them that an older version of
   * the analysis read. The run reads these again, whether they changed or not.
   */
  kept: { count: number; older: number };
  /** Repositories of the index that are no longer chosen. The run removes them. */
  dropped: { count: number; first: string[] };
}

/** The run that this app started last. */
export interface JobView extends ProcessView {
  /** Its row in the index, once that was seen. */
  run: string | null;
}

export class Job {
  private readonly process: Process;
  /** The row of its last run in the index. */
  private run: string | null = null;
  /** Those of the runs before it. */
  private readonly over = new Set<string>();

  constructor(
    private readonly settings: Settings,
    { env, command = sourceOf("src/main.ts"), cwd = folder }: ProcessOptions,
  ) {
    const { AF_CODEBASE_INDEX_DB_SCHEMA } = settings;
    const given = { ...databaseEnv(settings), AF_CODEBASE_INDEX_DB_SCHEMA };
    this.process = new Process(given, { env, command, cwd });
  }

  private settingsNow() {
    const given = Object.entries(this.process.settings()).filter(([, value]) => value);
    return schema.safeParse(Object.fromEntries(given));
  }

  /** What the settings name now. Null: they cannot be read. */
  named(): RepositoryChoice | null {
    const { data } = this.settingsNow();
    return data
      ? { gitlab: data.AF_CODEBASE_INDEX_GITLAB, github: data.AF_CODEBASE_INDEX_GITHUB }
      : null;
  }

  /** With which token to look around on GitLab for one of the two that work with it. */
  gitlabAccess(area: ChoiceArea): { url: string; token: string | undefined } {
    const env = this.process.settings();
    const own = { index: "AF_CODEBASE_INDEX_GITLAB_TOKEN", reviews: "AF_AUTO_REVIEW_GITLAB_TOKEN" };
    return {
      url: this.settings.AF_SCM_GITLAB_URL,
      token: env[own[area]] || env[own.index] || env[own.reviews] || env.GITLAB_TOKEN || undefined,
    };
  }

  /** `chosen`: what somebody picked in place of what the settings name. */
  plan(indexed: Indexed[], chosen: RepositoryChoice | null = null): JobPlan {
    const parsed = this.settingsNow();
    const settings = parsed.data ?? schema.parse({});
    const choice = chosen ?? {
      gitlab: settings.AF_CODEBASE_INDEX_GITLAB,
      github: settings.AF_CODEBASE_INDEX_GITHUB,
    };
    const { gitlab, github } = choice;
    const { kept, dropped } = effectOn(indexed, choice);
    const older = indexed.filter(
      ({ provider, slug, version }) =>
        version < ANALYSIS_VERSION && covered(choice[provider], slug),
    );
    const problem = parsed.error
      ? "invalid"
      : namesNothing(choice)
        ? "nothing"
        : gitlab.names.length && !settings.AF_CODEBASE_INDEX_GITLAB_TOKEN
          ? "token"
          : null;
    return {
      problem,
      said:
        parsed.error?.issues
          .map(({ path, message }) => `${path.join(".")}: ${message}`)
          .join(" ") ?? null,
      picked: !!chosen,
      gitlab: { ...gitlab, url: settings.AF_SCM_GITLAB_URL },
      github,
      model: settings.AF_CODEBASE_INDEX_MODEL ?? null,
      atOnce: settings.AF_CODEBASE_INDEX_MAX,
      kept: { count: kept, older: older.length },
      dropped: problem ? { count: 0, first: [] } : dropped,
    };
  }

  /** The state of the run, and what it wrote after this line. */
  look(after = 0): JobView {
    return { ...this.process.look(after), run: this.run };
  }

  /**
   * Hears which run the index says is in progress, and tells whether that is so. None was when this
   * app started its own, so the first one from then on is that, unless it is of an earlier one. A run
   * is over with its process, even if that had no time to write it down.
   */
  goesOn(run: string): boolean {
    if (this.over.has(run)) return false;
    if (this.process.running) this.run ??= run;
    return this.process.running || run !== this.run;
  }

  /** `more`: settings of this run alone. */
  start(more: Env = {}): void {
    if (this.process.running)
      throw new Refused("A run that this app started is still in progress.");
    if (this.run) this.over.add(this.run);
    this.run = null;
    this.process.start(more);
  }

  /** Asks the run to end, and waits until it has. */
  stop(): Promise<void> {
    return this.process.stop();
  }
}
