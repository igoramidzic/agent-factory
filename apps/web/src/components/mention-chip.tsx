import { pluginCatalog, type PluginId } from "@af/core/api-contract";
import { SquareTerminalIcon } from "lucide-react";
import { JiraLogo } from "@/components/jira-logo";
import { cn } from "@/lib/utils";

const icons = { jira: JiraLogo };
export const pluginColors = {
  jira: "text-[#0c66e4] dark:text-[#85b8ff]",
} satisfies Record<PluginId, string>;

export function PluginIcon({ id, className }: { id: PluginId; className: string }) {
  const Icon = icons[id];
  return <Icon brand className={className} />;
}

const icon = "size-3.5 shrink-0 self-center";

export function MentionChip({ plugin, path }: { plugin?: PluginId | undefined; path?: string }) {
  return (
    <span
      data-chip={plugin ?? "file"}
      title={plugin ? undefined : path}
      contentEditable={false}
      className={cn(
        "inline-flex max-w-full items-baseline gap-1 align-baseline font-medium",
        plugin ? pluginColors[plugin] : "text-info",
      )}
    >
      {plugin ? (
        <PluginIcon id={plugin} className={icon} />
      ) : (
        <SquareTerminalIcon className={icon} />
      )}
      <span className="truncate">
        {plugin ? pluginCatalog[plugin].name : path?.split("/").at(-1)}
      </span>
    </span>
  );
}
