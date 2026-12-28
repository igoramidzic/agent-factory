import { pluginCatalog, type ChatCommand, type MentionablePlugin } from "@af/core/api-contract";
import { ScrollTextIcon, SquareTerminalIcon } from "lucide-react";
import { JiraLogo } from "@/components/jira-logo";
import { cn } from "@/lib/utils";

const icons = { jira: JiraLogo };
export const pluginColors = {
  jira: "text-[#0c66e4] dark:text-[#85b8ff]",
} satisfies Record<MentionablePlugin, string>;

export function PluginIcon({ id, className }: { id: MentionablePlugin; className: string }) {
  const Icon = icons[id];
  return <Icon brand className={className} />;
}

const icon = "size-3.5 shrink-0 self-center";

export function MentionChip({
  plugin,
  skill,
  command,
  path,
}: {
  plugin?: MentionablePlugin | undefined;
  skill?: string | undefined;
  command?: ChatCommand | undefined;
  path?: string;
}) {
  // A command reads as it was typed.
  if (command)
    return (
      <span data-chip="command" contentEditable={false} className="font-medium text-info">
        <span className="opacity-60">/</span>
        {command}
      </span>
    );
  return (
    <span
      data-chip={plugin ?? (skill === undefined ? "file" : "skill")}
      title={(plugin ?? skill) ? undefined : path}
      contentEditable={false}
      className={cn(
        "inline-flex max-w-full items-baseline gap-1 align-baseline font-medium",
        plugin ? pluginColors[plugin] : "text-info",
      )}
    >
      {plugin ? (
        <PluginIcon id={plugin} className={icon} />
      ) : skill !== undefined ? (
        <ScrollTextIcon className={icon} />
      ) : (
        <SquareTerminalIcon className={icon} />
      )}
      <span className="truncate">
        {plugin ? pluginCatalog[plugin].name : (skill ?? path?.split("/").at(-1))}
      </span>
    </span>
  );
}
