/** What an operator should look at, and where it is explained. */

import type { Area, Overview } from "@af/admin-api";
import type { Json } from "@/lib/api";
import { noticeOf } from "@/lib/areas";
import { count, formatAgo, formatShare } from "@/lib/format";
import { HOSTS, to } from "@/lib/links";

export interface Item {
  area: Area;
  /** `bad`: something does not work. `warn`: it works, and somebody should look. */
  tone: "bad" | "warn";
  title: string;
  /** The same in a few words, below the name of its part in the navigation. */
  short: string;
  text: string;
  /** Where somebody can do something about it. */
  to: string;
  /** That page says so itself. */
  explained?: true;
}

const HOUR = 3_600_000;
/** A run each night, and half a day for one that starts late. */
const INDEX_AGE = 36 * HOUR;
/** A review starts within two minutes. So long after its turn, places are missing. */
const REVIEW_WAIT = 10 * 60_000;
const CHAT_WAIT = 60_000;
/** Fewer failures than this are no sign of anything. */
const FAILURES = 5;

const passed = (at: string, now: number) => now - Date.parse(at);
/** The first few of them. */
const some = (names: string[], most = 3) =>
  names.length > most
    ? `${names.slice(0, most).join(", ")} and ${names.length - most} more`
    : names.join(", ");

export function attention({ index, reviews, chats }: Json<Overview>, now: number): Item[] {
  const homes = { index: to.index, reviews: to.autoReview, chats: to.chats };
  const items: Item[] = Object.entries({ index, reviews, chats }).flatMap(([key, look]) => {
    const area = key as keyof typeof homes;
    // What was never set up is no trouble. Its card says how to do it.
    if (!look.problem || look.problem === "missing") return [];
    return {
      area,
      tone: "bad" as const,
      title: noticeOf(area, look.problem).title,
      short: "Cannot be read",
      text: `The database said: ${look.said}`,
      to: homes[area],
      explained: true as const,
    };
  });
  const add = (
    area: Area,
    tone: Item["tone"],
    short: string,
    title: string,
    text: string,
    to: string,
    more: Pick<Item, "explained"> = {},
  ) => items.push({ area, tone, short, title, text, to, ...more });

  if (index.data) {
    const { asOf, running, last, failing } = index.data;
    if (!running && last?.outcome === "lost")
      add(
        "index",
        "bad",
        "Last run was cut off",
        "The last run of the codebase index was cut off",
        "Its process went away without a word, often for want of memory. The next run goes on where it stopped.",
        to.runs,
      );
    else if (!running && last?.problem && last.outcome !== "stopped")
      add(
        "index",
        "bad",
        "Last run had a problem",
        "The last run of the codebase index had a problem",
        last.problem,
        to.runs,
      );
    if (!running && asOf && passed(asOf, now) > INDEX_AGE)
      add(
        "index",
        "warn",
        "Out of date",
        `The codebase index was last up to date ${formatAgo(asOf, now)}`,
        "Chats answer with what was in the repositories then. A run brings it up to date.",
        to.runs,
      );
    if (failing)
      add(
        "index",
        "warn",
        `${count(failing, "repository", "repositories")} not read`,
        `${count(failing, "repository", "repositories")} could not be read`,
        `What was read of ${failing === 1 ? "it" : "them"} before still answers. See why it failed.`,
        to.repositories({ state: "failed" }),
      );
  }

  if (reviews.data) {
    const { service, stages, readySince, blocked, watched, failed } = reviews.data;
    const line = stages.ready + stages.lost;
    if (!service.running && service.lookedAt && !service.idle)
      add(
        "reviews",
        "bad",
        "Not running",
        "Auto review is not running",
        `It last looked for new requests ${formatAgo(service.lookedAt, now)}.${line ? ` ${count(line, "request")} ${line === 1 ? "is" : "are"} in line.` : ""}`,
        to.queue,
        { explained: true },
      );
    else if (readySince && passed(readySince, now) > REVIEW_WAIT)
      add(
        "reviews",
        "warn",
        "Reviews wait too long",
        "Reviews wait longer than usual",
        `${count(line, "request")} in line, and the first could have started ${formatAgo(readySince, now)}. More places at once would help: AF_AUTO_REVIEW_MAX.`,
        to.queue,
      );
    const [first] = blocked;
    if (first && blocked.length === 1)
      add(
        "reviews",
        "bad",
        first.problem === "no_access"
          ? `No access to ${first.name.split("/").at(-1)}`
          : `${HOSTS[first.provider]} does not answer`,
        `Auto review cannot get at ${first.name}`,
        first.problem === "no_access"
          ? `${HOSTS[first.provider]} refuses its account. Nothing there is reviewed until it may read and comment.`
          : `${HOSTS[first.provider]} did not answer the last look. It tries again by itself.`,
        to.watchedRepositories,
      );
    else if (first)
      add(
        "reviews",
        "bad",
        `Cannot reach ${blocked.length} repositories`,
        `Auto review cannot get at ${blocked.length} of its ${watched} groups and repositories`,
        `Nothing in them is reviewed until it can: ${some(blocked.map(({ name }) => name))}.`,
        to.watchedRepositories,
      );
    if (failed)
      add(
        "reviews",
        "warn",
        `Gave up on ${count(failed, "request")}`,
        `Auto review gave up on ${count(failed, "open request")}`,
        failed === 1
          ? "Five tries failed. It waits for its next push now."
          : "Five tries of each failed. They wait for their next push now.",
        to.reviews({ filter: "failed", open: "true" }),
      );
  }

  if (chats.data) {
    const { lost, waiting, waitingSince, day, usual } = chats.data;
    if (lost)
      add(
        "chats",
        "bad",
        `${count(lost, "chat")} cut off`,
        `${count(lost, "chat")} lost ${lost === 1 ? "its" : "their"} process`,
        `Another process takes ${lost === 1 ? "it" : "them"} up within a minute. If that does not happen, the service is down.`,
        to.activity(),
      );
    if (waitingSince && passed(waitingSince, now) > CHAT_WAIT)
      add(
        "chats",
        "warn",
        `${count(waiting, "chat")} waiting`,
        `${count(waiting, "chat")} ${waiting === 1 ? "waits" : "wait"} for a free place`,
        `The first one asked ${formatAgo(waitingSince, now)}.`,
        to.activity(),
      );
    const [share, before] = [day.failed / (day.ended || 1), usual.failed / (usual.ended || 1)];
    if (day.failed >= FAILURES && share > before * 2)
      add(
        "chats",
        "warn",
        "More answers fail",
        "More answers fail than usual",
        `${count(day.failed, "answer")} of ${day.ended} in the last 24 hours, or ${formatShare(day.failed, day.ended)}. In the two weeks before it was ${formatShare(usual.failed, usual.ended)}.`,
        to.chatFailures,
      );
  }
  return items.sort((a, b) => Number(a.tone === "warn") - Number(b.tone === "warn"));
}
