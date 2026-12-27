/** Which repositories the index reads and auto review reviews. This is what the app writes itself. */

import {
  covered,
  namesNothing,
  repositoryChoice,
  type HostBrowser,
  type HostFolder,
  type RepositoryChoice,
} from "@af/core";
import type { Provider } from "@af/codebase-index";
import { readChoice, saveChoice, type StoredChoice } from "@af/db/connection";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { indexed, type Indexed } from "./codebase-index/runs";
import { AreaError, type Database } from "./database";
import { Failed, Refused } from "./http";

/** The two parts that work on repositories which somebody chooses. */
export type ChoiceArea = "index" | "reviews";

/** Who looks around on each code host. A text says why this person cannot. */
export type Browsers = Partial<Record<Provider, HostBrowser | string>>;

export interface ChoiceView extends StoredChoice {
  /** The code hosts that can be chosen from here. */
  hosts: Provider[];
}

/** What a choice does to the index. */
export interface ChoiceEffect {
  /** Repositories in the index that stay. */
  kept: number;
  /** Repositories that the next run removes. */
  dropped: { count: number; first: string[] };
}

export interface ChoiceParts {
  browsers: (area: ChoiceArea, request: FastifyRequest) => Browsers | Promise<Browsers>;
  /** Who asks. Null: nobody signs in here. */
  who: (request: FastifyRequest) => string | null;
  /** What the settings name now, where they can be read here. Otherwise the service wrote it down. */
  settings?: (area: ChoiceArea) => RepositoryChoice | null;
}

const HOSTS = { gitlab: "GitLab", github: "GitHub" } as const;
const SETTING = { index: "AF_CODEBASE_INDEX_READERS", reviews: "AF_AUTO_REVIEW_READERS" } as const;
/** A table that each part has had from its start. */
const FIRST_TABLE = { index: "runs", reviews: "reviews" } as const;
const LOOK_MS = 30_000;
const FIRST = 5;

async function stored(database: Database, area: ChoiceArea): Promise<StoredChoice> {
  try {
    return await database.read(area, readChoice);
  } catch (error) {
    if (!(error instanceof AreaError) || error.problem !== "missing") throw error;
    const older = await database.read(area, async (db) => {
      const { rows } = await db.query<{ found: boolean }>(
        "SELECT to_regclass($1) IS NOT NULL AS found",
        [FIRST_TABLE[area]],
      );
      return rows[0]!.found;
    });
    // The part runs, and has not started since there is something to choose.
    throw older ? new AreaError(area, "outdated", error.said, error) : error;
  }
}

/** What somebody picked for the index. Null: nobody did, or nobody could yet. */
export async function chosenForIndex(database: Database): Promise<RepositoryChoice | null> {
  try {
    return (await stored(database, "index")).chosen;
  } catch (error) {
    if (error instanceof AreaError && ["missing", "outdated"].includes(error.problem)) return null;
    throw error;
  }
}

export function effectOn(repositories: Indexed[], choice: RepositoryChoice): ChoiceEffect {
  const dropped = repositories.filter(({ provider, slug }) => !covered(choice[provider], slug));
  return {
    kept: repositories.length - dropped.length,
    dropped: { count: dropped.length, first: dropped.slice(0, FIRST).map(({ slug }) => slug) },
  };
}

const host = z.enum(["gitlab", "github"]);
const path = z.string().trim().min(1).max(500);

export function addChoices(
  app: FastifyInstance,
  database: Database,
  { browsers, who, settings }: ChoiceParts,
): void {
  for (const area of ["index", "reviews"] as const) {
    const view = async (request: FastifyRequest): Promise<ChoiceView> => {
      const known = await stored(database, area);
      const offered = await browsers(area, request);
      const named = settings?.(area) ?? known.settings;
      const inUse = known.chosen ?? named;
      const blocked = (one: Provider) => typeof (offered[one] ?? "") === "string";
      return {
        ...known,
        settings: named,
        // First the ones where this person can look around.
        hosts: host.options
          .filter((one) => one in offered || inUse?.[one].names.length)
          .sort((one, other) => Number(blocked(one)) - Number(blocked(other))),
      };
    };
    /** Asks the code host, as whoever asks here. */
    const look = async (
      request: FastifyRequest,
      provider: Provider,
      work: (browser: HostBrowser, signal: AbortSignal) => Promise<HostFolder>,
    ): Promise<HostFolder> => {
      const browser = (await browsers(area, request))[provider];
      if (!browser || typeof browser === "string")
        throw new Refused(browser || `${HOSTS[provider]} cannot be looked through here.`);
      try {
        return await work(browser, AbortSignal.timeout(LOOK_MS));
      } catch (error) {
        throw new Failed(
          `${HOSTS[provider]} did not list this. The log says why. You can still add a path by hand.`,
          `Could not look around on ${HOSTS[provider]}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };

    app.get(`/${area}/choice`, view);
    app.get(`/${area}/choice/open`, async (request) => {
      const query = z.object({ host, path: path.optional() }).parse(request.query);
      return look(request, query.host, (on, signal) => on.open(query.path ?? null, signal));
    });
    app.get(`/${area}/choice/find`, async (request) => {
      const query = z.object({ host, text: path }).parse(request.query);
      return look(request, query.host, (on, signal) => on.find(query.text, signal));
    });
    app.post(`/${area}/choice`, async (request) => {
      const { chosen, seen } = z
        .strictObject({
          chosen: repositoryChoice.nullable(),
          seen: z.iso.datetime().nullable(),
        })
        .parse(request.body);
      if (area === "index" && chosen && namesNothing(chosen))
        throw new Refused("Choose something. A run with nothing to read would only fail.");
      const by = who(request);
      const saved = await database
        .change(area, (db) => saveChoice(db, { chosen, by, seen: seen ? new Date(seen) : null }))
        .catch((error: unknown) => {
          if (error instanceof AreaError && error.problem === "forbidden")
            throw new Refused(
              `The database user of this app may not save this. Name it in ${SETTING[area]} where ${area === "index" ? "the job of the index" : "auto review"} runs, which then allows it at its next start.`,
            );
          throw error;
        });
      if (!saved)
        throw new Refused("Somebody else has changed this in the meantime. Load it again.");
      app.log.info({ area, by, chosen }, "Changed which repositories are chosen");
      return view(request);
    });
  }
  app.post("/index/choice/effect", async (request) => {
    const { chosen } = z.strictObject({ chosen: repositoryChoice }).parse(request.body);
    return effectOn(await indexed(database), chosen);
  });
}
