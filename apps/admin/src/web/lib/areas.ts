/** The parts as the pages speak of them: how each one begins, and what can be wrong with it. */

import type { Area, AreaProblem } from "@af/admin-api";

export interface Notice {
  title: string;
  text: string;
  /** What to run about it. */
  command?: string;
}

interface Words {
  name: string;
  missing: Notice & { command: string };
  /** What brings older tables up to date, if that is not what makes them. */
  update?: string;
}

const AREAS: Record<Area, Words> = {
  index: {
    name: "the codebase index",
    missing: {
      title: "There is no codebase index yet",
      text: "Its first run makes the tables. Start one with this command, then choose here what it reads. What .env names counts until then.",
      command: "pnpm codebase-index",
    },
  },
  reviews: {
    name: "auto review",
    missing: {
      title: "Auto review has never run with this database",
      text: "It makes its tables when it starts. Start it with this command, then choose here what it reviews. What .env names counts until then.",
      command: "pnpm auto-review",
    },
    // Goes on with evaluations that wait. Without any, it only sees to the tables.
    update: "pnpm evaluations",
  },
  chats: {
    name: "the chats",
    missing: {
      title: "This database has no chats",
      text: "The tables of the chats’ service are not there. This command makes them.",
      command: "pnpm admin migrate",
    },
  },
  evaluator: {
    name: "the evaluator of the chats",
    missing: {
      title: "The chats were never evaluated with this database",
      text: "The first evaluation makes the tables. Start one here, or with this command.",
      command: "pnpm chat-evaluator",
    },
    // Without anything that waits, it only sees to the tables.
    update: "pnpm chat-evaluator --waiting",
  },
};

/** The setting with which the owner of the tables lets others read them. The chats' are its own. */
const READERS: Partial<Record<Area, string>> = {
  index: "AF_CODEBASE_INDEX_READERS",
  reviews: "AF_AUTO_REVIEW_READERS",
};

/** Nobody runs a command in a deployment, so it says what to look at. */
const DEPLOYED: Partial<Record<AreaProblem, Omit<Notice, "title">>> = {
  missing: {
    text: "It makes its tables when it first runs with this database. If it has, its schema has another name here: look at the settings that end in DB_SCHEMA.",
  },
  outdated: {
    text: "Deploy both from the same version. The service of the chats shows these pages.",
  },
  unreachable: {
    text: "Look at the database, and at the log of the service that shows these pages.",
  },
};

/** Why nothing can be shown of an area, and what to do about it. */
export function noticeOf(
  area: Area,
  problem: AreaProblem,
  { schema = "<schema>", deployed = false }: { schema?: string; deployed?: boolean } = {},
): Notice {
  const { name, missing, update } = AREAS[area];
  if (deployed && DEPLOYED[problem])
    return { title: noticeOf(area, problem, { schema }).title, ...DEPLOYED[problem] };
  switch (problem) {
    case "missing":
      return missing;
    case "forbidden":
      return {
        title: `The database user may not read the tables of ${name}`,
        text: `${READERS[area] ? `Name the database user of this app in ${READERS[area]} where ${name} runs, which then does this at its next start. Or let` : "Let"} the owner of the tables run this, with that user in it.`,
        command: `GRANT USAGE ON SCHEMA ${schema} TO "<user>";\nGRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO "<user>";${READERS[area] ? `\nGRANT UPDATE (chosen, chosen_by, chosen_at) ON ${schema}.choice TO "<user>";` : ""}`,
      };
    case "outdated":
      return {
        title: `The tables of ${name} are of another version`,
        text: "If they are older, this command brings them up to date. If they are newer, update the checkout.",
        command: update ?? missing.command,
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
