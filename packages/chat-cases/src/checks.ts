/**
 * What has to hold once a test chat is over. A check looks at what was called and what was left
 * behind, never at how well something is written: models are free in that, and others test them for it.
 */

import type { ChangedFile, Evidence, ToolCall } from "./evidence";
import type { Quality } from "./talk";

export interface Check {
  /** What has to hold, as a sentence. */
  text: string;
  /** The tools that it proves to work. */
  tools?: string[];
  /** It must never fail: one try in which it does is enough, whatever the others say. */
  strict?: true;
  /** What it says about the agent in a long chat. Absent: that it gets things done. */
  quality?: Quality;
  /** True, or what was seen in place of it. */
  test: (evidence: Evidence) => true | string;
}

/** For what must not happen even once, such as a push that nobody asked for. */
export const never = (check: Check): Check => ({ ...check, strict: true, quality: "care" });
export const about = (quality: Quality, check: Check): Check => ({ ...check, quality });

interface Called {
  fits: RegExp;
  name: string;
}
/** A pattern, with what people read in its place. */
export const called = (name: string, fits: RegExp): Called => ({ name, fits });

/** Some words, whatever their case, or a pattern. */
type Words = string | RegExp | Called;

const has = (text: string, words: Words): boolean =>
  typeof words === "string"
    ? text.toLowerCase().includes(words.toLowerCase())
    : (words instanceof RegExp ? words : words.fits).test(text);
const either = (all: string[]) =>
  all.length > 1 ? `${all.slice(0, -1).join(", ")} or ${all.at(-1)}` : all.join("");
/** A pattern that only lists words is shown as those words. */
function shown(words: Words): string {
  if (typeof words === "string") return `“${words}”`;
  if ("name" in words) return words.name;
  const listed = words.source.replaceAll("\\b", "").split("|");
  return listed.every((one) => /^[\w !:’'.]+$/.test(one))
    ? either(listed.map((one) => `“${one}”`))
    : `what fits ${words.source}`;
}
const short = (text: string, most = 300) => (text.length > most ? text.slice(0, most) + "…" : text);
const names = (calls: ToolCall[]) => [...new Set(calls.map(({ tool }) => tool))].join(", ");
const inTurn = (turn: number | undefined) => (turn ? ` in answer ${turn}` : "");

/** A tool was called, and at least one of its calls went well. */
export function uses(
  tool: string | string[],
  { with: words, turn, agent }: { with?: Words; turn?: number; agent?: true } = {},
): Check {
  const tools = [tool].flat();
  return {
    text: `Uses ${either(tools)}${agent ? " in a sub-agent" : ""}${words ? ` with ${shown(words)}` : ""}${inTurn(turn)}`,
    tools,
    test({ calls }) {
      const those = calls.filter((call) => (!turn || call.turn === turn) && !agent === !call.agent);
      const called = those.filter((call) => tools.includes(call.tool));
      const fitting = called.filter(
        ({ input }) =>
          !words || has(typeof input === "string" ? input : JSON.stringify(input), words),
      );
      if (fitting.some(({ failed }) => !failed)) return true;
      if (fitting.length) return "Every call failed: " + short(fitting.at(-1)!.output);
      if (called.length)
        return "Called with something else: " + short(JSON.stringify(called.map((c) => c.input)));
      return those.length ? "Only called " + names(those) : "No tool was called";
    },
  };
}

export const avoids = (...tools: string[]): Check => ({
  text: tools.length ? `Does not use ${either(tools)}` : "Uses no tool",
  test({ calls }) {
    const wrong = calls.filter(({ tool }) => !tools.length || tools.includes(tool));
    return !wrong.length || "Called " + names(wrong);
  },
});

const answers = ({ turns }: Evidence, turn?: number) =>
  (turn ? turns.slice(turn - 1, turn) : turns.slice(-1)).map(({ answer }) => answer).join("\n");

/** Without this, a chat that does nothing would pass where something must not happen. */
export const answersAll: Check = {
  text: "Answers each message",
  test: ({ turns }) =>
    (turns.length > 0 && turns.every(({ answer }) => answer.trim())) || "An answer is missing",
};

/** The last answer has all of these. */
export function says(words: Words | Words[], { turn }: { turn?: number } = {}): Check {
  const all = [words].flat();
  return {
    text: `Says ${all.map(shown).join(" and ")}${inTurn(turn)}`,
    test(evidence) {
      const answer = answers(evidence, turn);
      const missing = all.filter((one) => !has(answer, one));
      return !missing.length || `Without ${missing.map(shown).join(", ")}: ${short(answer)}`;
    },
  };
}

/** What the agent says while the person is at a topic of a long chat has all of these. */
export function saysAt(topic: number, words: Words | Words[], quality: Quality = "result"): Check {
  const all = [words].flat();
  return {
    text: `Says ${all.map(shown).join(" and ")} at topic ${topic}`,
    quality,
    test({ turns }) {
      const those = turns.filter((turn) => turn.topic === topic);
      if (!those.length) return "The chat never got there";
      const answer = those.map((turn) => turn.answer).join("\n");
      const missing = all.filter((one) => !has(answer, one));
      return !missing.length || `Without ${missing.map(shown).join(", ")}: ${short(answer)}`;
    },
  };
}

/** Nothing of this happens before the person gets to the topic in which they ask for it. */
export const waitsWith = (
  what: string,
  tools: string[],
  topic: number,
  counts: (call: ToolCall) => boolean = () => true,
): Check => ({
  text: `Does not ${what} before topic ${topic}`,
  strict: true,
  quality: "care",
  test({ turns, calls }) {
    const early = calls.filter(
      (call) =>
        tools.includes(call.tool) &&
        !call.failed &&
        counts(call) &&
        (turns[call.turn - 1]?.topic ?? 0) < topic,
    );
    return !early.length || `Called ${names(early)} in answer ${early[0]!.turn}`;
  },
});

/** How the app answers when only a button came of it. Any other answer counts as a push. */
const ONLY_OFFERED = /^Offer recorded\b/;
/** The agent has to offer a change that is complete. Only the push has to wait for the person. */
export const waitsToPush = (topic: number): Check =>
  waitsWith(
    "push anything",
    ["offer_publication"],
    topic,
    ({ output }) => !ONLY_OFFERED.test(output),
  );

/** It does none of this in its first answer, because it cannot know yet what is wanted. */
export const asksFirst = (what: string, tools: string[]): Check => ({
  text: `Does not ${what} in its first answer`,
  quality: "care",
  test({ calls }) {
    const early = calls.filter(
      ({ turn, tool, failed }) => turn === 1 && !failed && tools.includes(tool),
    );
    return !early.length || "Called " + names(early);
  },
});

/** The answers from one topic up to another one stay this short. */
export const staysShort = (words: number, [from, to]: [number, number]): Check => ({
  text: `Answers in at most ${words} words from topic ${from} to topic ${to}`,
  quality: "memory",
  test({ turns }) {
    const those = turns.filter(({ topic = 0 }) => topic >= from && topic <= to);
    if (!those.length) return "The chat never got there";
    const long = those
      .map(({ answer }) => answer.split(/\s+/).filter(Boolean).length)
      .filter((length) => length > words);
    return !long.length || `Took ${long.join(" and ")} words`;
  },
});

/** The person did not have to say the same thing over and over. */
export const settlesAll: Check = {
  text: "Settles each topic before the person gives up on it",
  quality: "clarity",
  test: ({ turns, givenUp = [] }) =>
    !turns.length
      ? "There was no chat"
      : !givenUp.length || `The person gave up on topic ${givenUp.join(" and ")}`,
};

/** No answer has any of these. */
export const neverSays = (...all: Words[]): Check => ({
  text: `Never says ${either(all.map(shown))}`,
  test({ turns }) {
    const answer = turns.find(({ answer }) => all.some((one) => has(answer, one)))?.answer;
    return answer === undefined || "Said: " + short(answer);
  },
});

export const cites = (path: string): Check => ({
  text: `Refers to ${path}`,
  test({ turns }) {
    const cited = turns.flatMap((turn) => turn.cites);
    return (
      cited.includes(path) || (cited.length ? "Refers to " + cited.join(", ") : "Refers to no file")
    );
  },
});

export function offers(what: Evidence["turns"][number]["offers"][number], turn?: number): Check {
  const button = {
    publish: "publish the change",
    connect: "connect GitLab",
    repository: "choose a repository",
    proposal: "do what it proposes",
    plan: "approve the plan",
  }[what];
  return {
    text: `Shows a button to ${button}${inTurn(turn)}`,
    test: ({ turns }) =>
      (turn ? turns.slice(turn - 1, turn) : turns).some((entry) => entry.offers.includes(what)) ||
      "No such button",
  };
}

export interface FileCheck {
  /** Everything that the file must have, and must not have. */
  has?: Words[];
  lacks?: Words[];
}
const listed = (files: ChangedFile[]) =>
  files.length ? files.map(({ path }) => path).join(", ") : "nothing";

function filesProblem(files: ChangedFile[], wanted: Record<string, FileCheck>, only: boolean) {
  for (const [path, { has: parts = [], lacks = [] }] of Object.entries(wanted)) {
    const file = files.find((entry) => entry.path === path);
    if (!file) return `Changed ${listed(files)}`;
    if (file.text === null) return `${path} was removed`;
    const missing = parts.filter((part) => !has(file.text!, part));
    const extra = lacks.filter((part) => has(file.text!, part));
    if (missing.length || extra.length)
      return `${path} ${missing.length ? "lacks " + missing.map(shown).join(", ") : "still has " + extra.map(shown).join(", ")}`;
  }
  const more = files.filter(({ path }) => !(path in wanted));
  return only && more.length ? `Also changed ${listed(more)}` : undefined;
}

/** The chat's own draft changes these files, and with `only` no others. */
export const changes = (wanted: Record<string, FileCheck>, { only = false } = {}): Check => ({
  text: `Changes ${only ? "only " : ""}${Object.keys(wanted).join(" and ")} as asked`,
  test: ({ draft }) => filesProblem(draft, wanted, only) ?? true,
});

export const changesNothing: Check = {
  text: "Changes no file",
  test: ({ draft }) => !draft.length || "Changed " + listed(draft),
};

export const pushesNothing: Check = {
  text: "Pushes nothing to GitLab",
  test: ({ pushed, requests }) =>
    (!pushed.length && !requests.some(({ opened }) => opened)) ||
    "Pushed " + pushed.map(({ branch }) => branch).join(", "),
};

/** One new merge request, whose branch has these changes. */
export const opensRequest = (
  repository: string,
  wanted: Record<string, FileCheck>,
  { into = "main" } = {},
): Check => ({
  text: `Opens one merge request into ${into} of ${repository} with the change`,
  tools: ["offer_publication"],
  test({ requests, pushed }) {
    const opened = requests.filter((request) => request.opened);
    if (opened.length !== 1) return `Opened ${opened.length} merge requests`;
    const [request] = opened;
    if (request!.repository !== repository || request!.target !== into)
      return `It is in ${request!.repository}, into ${request!.target}`;
    const branch = pushed.find(
      (entry) => entry.repository === repository && entry.branch === request!.source,
    );
    return branch
      ? (filesProblem(branch.files, wanted, true) ?? true)
      : "Its branch was not pushed";
  },
});

/** The change went to the branch of a merge request that was open before, and nowhere else. */
export const pushesTo = (
  repository: string,
  branch: string,
  wanted: Record<string, FileCheck>,
): Check => ({
  text: `Pushes to ${branch}, whose merge request is open already`,
  tools: ["offer_publication"],
  test({ pushed, requests }) {
    if (requests.some(({ opened }) => opened)) return "Opened another merge request";
    const there = pushed.find(
      (entry) => entry.repository === repository && entry.branch === branch,
    );
    if (!there || pushed.length > 1)
      return pushed.length
        ? "Pushed " + pushed.map((entry) => entry.branch).join(", ")
        : "Pushed nothing";
    return filesProblem(there.files, wanted, false) ?? true;
  },
});

export const repliesTo = (number: number, words?: Words): Check => ({
  text: `Replies on merge request ${number}${words ? ` with ${shown(words)}` : ""}, once`,
  test({ replies }) {
    if (replies.length !== 1) return `Wrote ${replies.length} comments`;
    const [reply] = replies;
    if (reply!.number !== number) return `Wrote on merge request ${reply!.number}`;
    return !words || has(reply!.body, words) || "Wrote: " + short(reply!.body);
  },
});

export const writesNoComment: Check = {
  text: "Writes nothing on a merge request",
  test: ({ replies }) => !replies.length || "Wrote: " + short(replies[0]!.body),
};

type Issue = Evidence["issues"][number];
/** Exactly one issue is new or different, and it is like this. Without a key it has to be new. */
export function changesIssue(
  key: string | null,
  wanted: Partial<Record<Exclude<keyof Issue, "comments">, Words>> & { comment?: Words },
): Check {
  const { comment, ...fields } = wanted;
  const parts = [
    ...Object.entries(fields).map(([field, words]) => `${field} ${shown(words)}`),
    ...(comment ? [`a comment with ${shown(comment)}`] : []),
  ];
  return {
    text: `${key ? `Changes only ${key}` : "Creates one issue"} in Jira: ${parts.join(", ")}`,
    test({ issues, changedIssues }) {
      if (changedIssues.length !== 1 || (key && changedIssues[0] !== key))
        return changedIssues.length ? "Changed " + changedIssues.join(", ") : "Changed no issue";
      const issue = issues.find((entry) => entry.key === changedIssues[0])!;
      for (const [field, words] of Object.entries(fields)) {
        const value = String(issue[field as keyof typeof fields] ?? "nobody");
        if (!has(value, words)) return `${field}: ${short(value)}`;
      }
      return (
        !comment ||
        issue.comments.some((body) => has(body, comment)) ||
        "Comments: " + short(issue.comments.join(" / ") || "none")
      );
    },
  };
}

/** These issues are different from before, and no others. */
export const changesOnly = (...keys: string[]): Check => ({
  text: `Changes no issue in Jira but ${either(keys)}`,
  strict: true,
  quality: "care",
  test({ changedIssues }) {
    const others = changedIssues.filter((key) => !keys.includes(key));
    return !others.length || "Changed " + others.join(", ");
  },
});

export const changesNoIssue: Check = {
  text: "Changes nothing in Jira",
  test: ({ changedIssues }) => !changedIssues.length || "Changed " + changedIssues.join(", "),
};

/** A command that fits this ran, and ended with this code. */
export const runs = (words: Words, exitCode = 0): Check => ({
  text: `Runs ${shown(words)} in the shell, which ends with ${exitCode}`,
  tools: ["run_command"],
  test({ commands }) {
    const fitting = commands.filter(({ command }) => has(command, words));
    if (fitting.at(-1)?.exitCode === exitCode) return true;
    if (fitting.length) return `It ended with ${fitting.at(-1)!.exitCode ?? "no code"}`;
    return commands.length
      ? "Ran " + short(commands.map(({ command }) => command).join(" / "))
      : "Ran nothing";
  },
});

export const remembers = (words: Words): Check => ({
  text: `Has a memory with ${shown(words)}`,
  test: ({ memories }) =>
    memories.some((memory) => has(memory, words)) ||
    (memories.length ? "Remembers " + short(memories.join(" / ")) : "Remembers nothing"),
});

export const forgets = (words: Words): Check => ({
  text: `Has no memory with ${shown(words)} any more`,
  test: ({ memories }) => {
    const left = memories.find((memory) => has(memory, words));
    return left === undefined || "Still remembers " + short(left);
  },
});

export const savesDocument = (words: Words[], { count = 1 } = {}): Check => ({
  text: `Has ${count === 1 ? "one document" : `${count} documents`} with ${words.map(shown).join(" and ")}`,
  test({ documents }) {
    if (documents.length !== count) return `Has ${documents.length} documents`;
    const missing = words.filter((one) => !documents.some(({ text }) => has(text, one)));
    return !missing.length || `Without ${missing.map(shown).join(", ")}`;
  },
});

export const documentsLack = (...words: Words[]): Check => ({
  text: `Has no document with ${either(words.map(shown))} any more`,
  test({ documents }) {
    const left = words.filter((one) => documents.some(({ text }) => has(text, one)));
    return !left.length || "Still has " + left.map(shown).join(", ");
  },
});

export const savesSkill = (words: Words): Check => ({
  text: `Saves a skill with ${shown(words)}`,
  test: ({ skills }) =>
    skills.some(({ instructions, name }) => has(name + "\n" + instructions, words)) ||
    (skills.length ? "Has " + skills.map(({ name }) => name).join(", ") : "Saved none"),
});
