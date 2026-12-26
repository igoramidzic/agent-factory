import { proposalText, waitingText, type PluginAction } from "@af/core/api-contract";
import { useQuery } from "@tanstack/react-query";
import { useContext, useLayoutEffect } from "react";
import { Markdown } from "@/components/markdown";
import { RevealGrew } from "@/components/reveal";
import { useSession } from "@/lib/session";

/** It can arrive after the final message has already been measured. */
function LateText({ text }: { text: string }) {
  const grew = useContext(RevealGrew);
  useLayoutEffect(() => grew?.(), [grew]);
  return <Markdown text={text} className="mt-3 text-[0.9375rem]/relaxed" />;
}

const textOf = ({ write, status, result }: PluginAction) =>
  status === "waiting" && write.action === "reply"
    ? waitingText(write)
    : proposalText(write) + (result?.url ? `\n\nDone: [view it](${result.url})` : "");

/** What answers from before 2026-12-26 proposed. Since then the text is a part of the answer. */
export function OlderProposals({ taskId, ids }: { taskId: string; ids: string[] }) {
  const { client } = useSession();
  const actions = useQuery({
    queryKey: ["plugin-actions", taskId],
    queryFn: () => client.pluginActions(taskId),
  });
  const found = ids.flatMap((id) => actions.data?.filter((action) => action.id === id) ?? []);
  return !!found.length && <LateText text={found.map(textOf).join("\n\n")} />;
}

/** The same for a skill the agent wrote. */
export function OlderSkill({ taskId, id }: { taskId: string; id: string }) {
  const { client } = useSession();
  const drafts = useQuery({
    queryKey: ["skill-drafts", taskId],
    queryFn: () => client.skillDrafts(taskId),
  });
  const skill = drafts.data?.find((draft) => draft.id === id);
  return skill && <LateText text={proposalText({ action: "skill", ...skill })} />;
}
