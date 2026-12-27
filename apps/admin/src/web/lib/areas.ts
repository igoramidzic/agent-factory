/** The three parts as the pages speak of them: how each one begins, and what can be wrong with it. */

import type { Area, AreaProblem } from "../../server/database";

export interface Notice {
  title: string;
  text: string;
  /** What to run about it. */
  command?: string;
}

const AREAS: Record<Area, { name: string; missing: Notice & { command: string } }> = {
  index: {
    name: "the codebase index",
    missing: {
      title: "There is no codebase index yet",
      text: "Its first run makes the tables and fills them. Name the GitLab groups or GitHub owners to read in .env, and start a run on the page Runs or with this command.",
      command: "pnpm codebase-index",
    },
  },
  reviews: {
    name: "auto review",
    missing: {
      title: "Auto review has never run with this database",
      text: "It makes its tables when it starts. Name the groups or repositories to review in .env, and start it with this command.",
      command: "pnpm auto-review",
    },
  },
  chats: {
    name: "the chats",
    missing: {
      title: "This database has no chats",
      text: "The tables of the chats’ service are not there. This command makes them.",
      command: "pnpm admin migrate",
    },
  },
};

/** Why nothing can be shown of an area, and what to do about it. */
export function noticeOf(area: Area, problem: AreaProblem, schema = "<schema>"): Notice {
  const { name, missing } = AREAS[area];
  switch (problem) {
    case "missing":
      return missing;
    case "forbidden":
      return {
        title: `The database user may not read the tables of ${name}`,
        text: "Let the owner of the tables run this, with the database user of this app in it.",
        command: `GRANT USAGE ON SCHEMA ${schema} TO "<user>";\nGRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO "<user>";`,
      };
    case "outdated":
      return {
        title: `The tables of ${name} do not fit this checkout`,
        text: "If they are older, this command brings them up to date. If they are newer, update the checkout.",
        command: missing.command,
      };
    case "unreachable":
      return {
        title: "The database does not answer",
        text: "Check that it runs, and that DATABASE_URL in .env leads to it. The one for this machine starts with this command.",
        command: "pnpm dev",
      };
    case "slow":
      return {
        title: "The database took too long to answer",
        text: "Try again. If it stays like this, look at its load.",
      };
  }
}
