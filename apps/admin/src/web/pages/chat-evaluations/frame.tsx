/** What several pages about the evaluations of the chats show. */

import { ScaleIcon } from "lucide-react";
import type { ChatRunner } from "@af/admin-api";
import { KindMark } from "@/components/evaluations/list";
import { RunnerPanel } from "@/components/evaluations/runner-panel";
import { Ago } from "@/components/time";
import { useApi } from "@/lib/api";

/** Beside the name of an evaluation that tries a judge. The others are what one expects. */
export const JudgeLabel = () => <KindMark kind={{ label: "Judge", icon: ScaleIcon }} />;

/** Why nothing that is started here would run, and what to do about it. */
export function ChatRunnerNotice() {
  const { data: runner } = useApi<ChatRunner>("/chat-evaluations/runner", {}, { every: 10_000 });
  if (!runner || runner.state === "ready") return null;
  const { state, seenAt, said } = runner;
  const [title, text] = {
    new: [
      "The evaluator has not started yet",
      "It starts together with the service of the chats, which takes about a minute. If this message stays, look for “The chat evaluator ended” in the log of that service.",
    ],
    gone: [
      "The evaluator is not running",
      <>
        It was last seen <Ago at={seenAt} />. An evaluation that you start now waits, and begins by
        itself when the evaluator is back. If this message stays, look for “The chat evaluator
        ended” in the log of the chats’ service.
      </>,
    ],
    broken: [
      "The last evaluation ended with an error",
      "This is what it said last. To try again, let an evaluation go on or start one.",
    ],
  }[state];
  return <RunnerPanel title={title} text={text} said={said} />;
}
