import type { TaskDetailDto } from "@af/core/api-contract";
import {
  ArchiveIcon,
  FileDiffIcon,
  LinkIcon,
  MessageCircleIcon,
  SquareIcon,
  UploadIcon,
} from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import type { ChatBoxState } from "@/components/chat-box";
import type { ChatPanelState } from "@/components/chat-panel";
import { planCommand } from "@/components/plan";
import { ShareChat } from "@/components/share-chat";
import { copyChatLink } from "@/components/task-summary";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useArchive } from "@/hooks/use-archive";
import { navigationCommands, type SlashCommand } from "@/lib/commands";
import { isActive } from "@/lib/task-list";

/** What can be done with a chat: its slash commands, its menu and the buttons over it. */
export function useChatActions(
  id: string,
  task: TaskDetailDto | undefined,
  box: ChatBoxState,
  panel: ChatPanelState,
) {
  const navigate = useNavigate();
  const archive = useArchive(id);
  const [sharing, setSharing] = useState(false);
  const live = !!task && isActive(task);
  // The service decides the same way.
  const canShare = task?.workflow === "conversation" && !task.agent && !task.setupEnvironment;
  const { onSideChat } = panel.links;
  const archiveAction = {
    name: "/archive" as const,
    keywords: ["hide", "done"],
    icon: ArchiveIcon,
    disabled: live || archive.isPending,
    run: () => archive.mutate(id),
  };
  const archiveHint = live ? "Archive it once it has stopped" : undefined;
  const sideChat = onSideChat && {
    name: "/side-chat" as const,
    label: "Start side chat",
    keywords: ["btw", "sidechat", "side chat", "aside", "by the way"],
    icon: MessageCircleIcon,
    run: () => onSideChat(crypto.randomUUID()),
  };
  const commands: SlashCommand[] = [
    {
      name: "/changes",
      label: "View changes",
      keywords: ["diff", "files", "edits"],
      icon: FileDiffIcon,
      run: () => panel.openChanges(),
    },
    { ...archiveAction, label: archiveHint ?? "Archive this chat" },
    {
      name: "/copy-link",
      label: "Copy private link",
      keywords: ["link", "url"],
      icon: LinkIcon,
      run: copyChatLink,
    },
  ];
  if (sideChat) commands.push(sideChat);
  if (box.selection) commands.push(box.picker.command);
  if (box.plan) commands.push(planCommand(box.plan.on, box.plan.set));
  if (live)
    commands.push({
      name: "/stop",
      label: "Stop task",
      keywords: ["cancel", "interrupt"],
      icon: SquareIcon,
      run: () => box.cancel.mutate(),
    });
  if (canShare)
    commands.push({
      name: "/share",
      label: "Share chat",
      keywords: ["link", "read-only", "colleague"],
      icon: UploadIcon,
      run: () => setSharing(true),
    });
  commands.push(...navigationCommands((to) => void navigate(to)));
  return {
    archiving: archive.isPending,
    commands,
    menu: (
      <>
        {sideChat && (
          <DropdownMenuItem onSelect={sideChat.run}>
            <sideChat.icon /> {sideChat.label}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          disabled={archiveAction.disabled}
          title={archiveHint}
          onSelect={archiveAction.run}
        >
          <archiveAction.icon /> Archive
        </DropdownMenuItem>
      </>
    ),
    buttons: canShare && (
      <>
        <Button
          variant="ghost"
          size="icon-sm"
          title="Share chat"
          aria-label="Share chat"
          className="shrink-0 text-muted-foreground"
          onClick={() => setSharing(true)}
        >
          <UploadIcon />
        </Button>
        {sharing && <ShareChat id={id} onClose={() => setSharing(false)} />}
      </>
    ),
  };
}
