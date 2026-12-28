import {
  ArrowDownIcon,
  ArrowUpIcon,
  CornerDownLeftIcon,
  FileIcon,
  FolderGit2Icon,
  ScrollTextIcon,
  type LucideIcon,
} from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  builtInSkills,
  composerMentions,
  mentionablePlugins,
  planMention,
  pluginCatalog,
  skillCommand,
  type ComposerMention,
  type MentionablePlugin,
} from "@af/core/api-contract";
import { Link } from "react-router";
import { PluginIcon, pluginColors } from "@/components/mention-chip";
import { cn } from "@/lib/utils";
import { usePlugins } from "@/hooks/use-plugins";
import { useSkills } from "@/hooks/use-skills";
import { focusAt, promptLimit, type ComposerField } from "@/components/composer-input";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { useComposerHistory } from "@/hooks/use-composer-history";
import { matchSlashCommands, type SlashCommand } from "@/lib/commands";
import {
  mentionAt,
  useFileSuggestions,
  type FileScope,
  type FileSuggestion,
} from "@/hooks/use-file-suggestions";

interface PluginSuggestion extends FileSuggestion {
  plugin: MentionablePlugin;
}

/** A skill, the person's own or the app's. It starts the message, which then says what to do. */
interface SkillSuggestion {
  skill: string;
  name: string;
  label: string;
  /** What to add, while the message is only the name. */
  hint: string;
  icon: LucideIcon;
}

type Suggestion = SlashCommand | SkillSuggestion | FileSuggestion | PluginSuggestion;

// A file can have the same name as a plugin.
const optionKey = (item: Suggestion) => ("plugin" in item ? "plugin:" : "") + item.name;

/**
 * Slash commands run from the start of the prompt, where skills are inserted. Mentions insert at
 * the caret.
 */
export function useComposerSuggestions(
  input: RefObject<ComposerField | null>,
  commands: SlashCommand[] | undefined,
  files: FileScope | undefined,
  value: string,
  onChange: (value: string) => void,
  historyScope: string,
  plugins: boolean,
  editable: boolean,
) {
  const id = useId();
  const history = useComposerHistory(value, historyScope);
  const selected = useRef<HTMLDivElement>(null);
  // null closes the list. An edit starts over, with nothing chosen.
  const [highlight, setHighlight] = useState<string | null>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const restore = useRef<number | null>(null);
  const mention =
    editable && (files || plugins) && caret !== null && highlight !== null
      ? mentionAt(value, caret)
      : undefined;
  const fileResults = useFileSuggestions(files, mention?.query);
  const slash = value.trimStart().startsWith("/");
  const skillList = useSkills(plugins && slash).data;
  const skills: SkillSuggestion[] =
    plugins && slash
      ? [
          ...builtInSkills.map(({ name, label, hint }) => ({ name, label, hint })),
          ...(skillList ?? []).map(({ name, description }) => ({ name, label: description })),
        ].map((skill) => ({
          hint: "Add details, or just send it",
          ...skill,
          skill: skill.name,
          name: "/" + skill.name,
          icon: ScrollTextIcon,
        }))
      : [];
  // Keep a matching @query editable until the user selects it or finishes typing.
  function visibleMentions(text: string, editing?: number): ComposerMention[] {
    const mentions =
      files || plugins
        ? composerMentions(text).filter((token) =>
            token.plugin ? plugins && token.index !== editing : !!files,
          )
        : [];
    // Without a space after it, the name can still become another one.
    const named = /^\s*\S+\s/.test(text);
    const plan = named && commands?.some(({ name }) => name === "/plan") && planMention(text);
    if (plan) mentions.unshift(plan);
    const name = named && !plan ? skillCommand(text) : undefined;
    if (name && skills.some(({ skill }) => skill === name))
      mentions.unshift({ index: text.indexOf("/"), raw: "/" + name, title: name, skill: name });
    return mentions;
  }
  const tokens = visibleMentions(value, mention?.start);
  const used = new Set(tokens.map((token) => token.plugin).filter(Boolean));
  const candidates =
    plugins && mention
      ? mentionablePlugins.filter((id) => id.startsWith(mention.query.toLowerCase()))
      : [];
  const directory = usePlugins(!!(candidates.length || used.size));
  const statusOf = (id: MentionablePlugin) =>
    directory.data?.plugins.find((plugin) => plugin.id === id);
  const choices = candidates.flatMap((id): PluginSuggestion[] => {
    const status = statusOf(id);
    if (!status) return [];
    const { name, description } = pluginCatalog[id];
    return [
      {
        plugin: id,
        name,
        title: status.demo ? name + " demo" : name,
        label: status.connected ? description : "Connect in Settings",
      },
    ];
  });
  const groups: { label: string; matches: Suggestion[]; status?: string | undefined }[] = [];
  if (choices.length) groups.push({ label: "Plugins", matches: choices });
  if (fileResults)
    groups.push({
      label: fileResults.repositories ? "Repositories" : "Files",
      matches: fileResults.matches,
      status: fileResults.status,
    });
  const suggestions = groups.length > 0;
  /** Closest first, where the list below keeps each kind together. */
  const ranked =
    !suggestions && editable && commands && highlight !== null
      ? matchSlashCommands<SlashCommand | SkillSuggestion>([...commands, ...skills], value)
      : [];
  for (const [label, isSkill] of [
    ["Commands", false],
    ["Skills", true],
  ] as const) {
    const found = ranked.filter((item) => "skill" in item === isSkill);
    if (found.length) groups.push({ label, matches: found });
  }
  const matches = groups.flatMap((group) => group.matches);
  const enabled = (item: Suggestion) => !("disabled" in item && item.disabled);
  const available = matches.filter(enabled);
  // Typing a name highlights the best match. A list that just opened, or a repository that
  // was just entered, waits for the arrow keys or the pointer.
  const query = mention ? mention.query.slice(mention.query.lastIndexOf("/") + 1) : value.slice(1);
  const active =
    available.find((command) => optionKey(command) === highlight) ??
    (query ? (ranked.find(enabled) ?? available[0]) : undefined);
  const open = suggestions || matches.length > 0;
  const activeKey = active && optionKey(active);
  useLayoutEffect(() => {
    if (restore.current === null) return;
    const position = restore.current;
    restore.current = null;
    if (input.current) focusAt(input.current, position);
  });
  useLayoutEffect(() => {
    if (open) input.current?.scrollIntoView({ block: "nearest" });
  }, [input, open]);
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [activeKey]);

  /** A skill, or a command that takes words after it, can start the message. */
  const starts = (command: Suggestion) =>
    "skill" in command || ("run" in command && !!command.takesWords && !command.on);

  function run(command = active) {
    if (!command) return;
    input.current?.focus({ preventScroll: true });
    if ("run" in command && !starts(command)) {
      if (command.disabled) return;
      setHighlight(null);
      onChange("");
      command.run();
      return;
    }
    if ("skill" in command || "run" in command) {
      fill(command.name + " ");
      return;
    }
    if (!mention) return;
    const path =
      command.repository || "plugin" in command ? command.name : JSON.stringify(command.name);
    const after = value.slice(mention.end);
    const space = command.repository || /^\s/.test(after) ? "" : " ";
    const before = value.slice(0, mention.start) + "@" + path + space;
    const next = before + after;
    if (next.length > promptLimit) return;
    restore.current = before.length + (!command.repository && after.startsWith(" ") ? 1 : 0);
    history.record(next, caret, restore.current, !command.repository || tokens.length > 0);
    setCaret(restore.current);
    setHighlight(command.repository ? "" : null);
    onChange(next);
  }

  /** Fills the box as if the text had been typed, so undo takes it out again. */
  function fill(next: string) {
    restore.current = next.length;
    history.record(next, caret, next.length, true);
    setCaret(next.length);
    setHighlight(null);
    onChange(next);
  }

  function handleKey(event: KeyboardEvent<ComposerField>) {
    if (editable && (files || plugins)) {
      const previous = history.navigate(event);
      if (previous) {
        restore.current = previous.caret;
        setCaret(previous.caret);
        setHighlight(null);
        onChange(previous.text);
      }
      if (event.defaultPrevented) return true;
    }
    if (!open || event.shiftKey) return false;
    if (
      event.key === "Enter" ||
      (active && (suggestions || starts(active)) && event.key === "Tab")
    ) {
      if (!event.repeat) run();
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      if (available.length) {
        const from = active ? available.indexOf(active) : event.key === "ArrowUp" ? 0 : -1;
        const next = from + (event.key === "ArrowUp" ? -1 : 1);
        setHighlight(optionKey(available.at(next % available.length)!));
      }
    } else if (event.key === "Escape") {
      setHighlight(null);
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  function trackCaret(next: number | null) {
    if (next !== caret) {
      setCaret(next);
      const atChip = tokens.some((token) => token.index + token.raw.length === next);
      setHighlight(atChip ? null : "");
    }
  }

  function renderOption(command: Suggestion) {
    return (
      <div
        key={optionKey(command)}
        id={id + matches.indexOf(command)}
        ref={command === active ? selected : undefined}
        role="option"
        aria-selected={command === active}
        aria-disabled={"disabled" in command && command.disabled}
        aria-label={
          "title" in command ? [command.title, command.label].filter(Boolean).join(" ") : undefined
        }
        title={"title" in command ? command.name : undefined}
        className="flex min-h-7 shrink-0 cursor-pointer items-center gap-2.5 px-2.5 py-1 text-xs font-normal select-none aria-disabled:cursor-default aria-disabled:opacity-60 aria-selected:bg-accent aria-selected:text-accent-foreground"
        onPointerMove={() => {
          if (!("disabled" in command && command.disabled)) setHighlight(optionKey(command));
        }}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => run(command)}
      >
        {"title" in command ? (
          <>
            {"plugin" in command ? (
              <PluginIcon id={command.plugin} className="size-4 shrink-0" />
            ) : command.repository ? (
              <FolderGit2Icon className="size-4 shrink-0 text-muted-foreground" />
            ) : (
              <FileIcon className="size-4 shrink-0 text-muted-foreground" />
            )}
            <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:gap-2">
              <span
                className={cn(
                  "truncate sm:max-w-[60%] sm:shrink-0",
                  "plugin" in command && pluginColors[command.plugin],
                )}
              >
                {command.title}
              </span>
              <span className="truncate text-muted-foreground">{command.label}</span>
            </span>
          </>
        ) : (
          <>
            <command.icon className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate">
              {command.name.slice(1)}{" "}
              <span className="ml-1 text-[0.8125rem] text-muted-foreground">{command.label}</span>
            </span>
          </>
        )}
        {command === active && <CornerDownLeftIcon className="ml-auto size-3.5 shrink-0" />}
      </div>
    );
  }

  return {
    open,
    run,
    fill,
    handleKey,
    inputProps: {
      tokens,
      // A skill on its own still leaves something to say. Its chip hides the usual placeholder.
      ghost: skills.find(({ name }) => tokens[0]?.skill && value.trim() === name)?.hint,
      "aria-autocomplete":
        editable && (commands || files || plugins) ? ("list" as const) : undefined,
      "aria-controls": open ? id : undefined,
      "aria-activedescendant": active ? id + matches.indexOf(active) : undefined,
      onCaret: trackCaret,
      onFocus: () => setHighlight(""),
      onEdit: (text: string, position: number | null) => {
        const editing = position === null ? undefined : mentionAt(text, position)?.start;
        const atChip = tokens.some(
          (token) =>
            token.plugin && token.index === editing && text.startsWith(token.raw, token.index),
        );
        if (files || plugins) {
          history.record(
            text,
            caret,
            position,
            tokens.length > 0 || visibleMentions(text, editing).length > 0,
          );
        }
        setCaret(position);
        setHighlight(atChip ? null : "");
        onChange(text);
      },
    },
    pluginBadge: mentionablePlugins
      .filter((id) => used.has(id) && statusOf(id)?.connected === false)
      .map((id) => (
        <Link
          key={id}
          to="/settings/plugins"
          className="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          title="Open plugin settings"
        >
          <PluginIcon id={id} className="size-3.5" />
          <span>
            Connect <span className={pluginColors[id]}>{pluginCatalog[id].name}</span>
            {statusOf(id)?.demo && " demo"}
          </span>
        </Link>
      )),
    menu: open && (
      <Popover open onOpenChange={() => setHighlight(null)}>
        <PopoverAnchor virtualRef={input} />
        <PopoverContent
          id={id}
          role="listbox"
          aria-label={
            choices.length ? "Mentions" : suggestions ? "File suggestions" : "Slash commands"
          }
          side="top"
          avoidCollisions={false}
          align="start"
          sideOffset={8}
          collisionPadding={8}
          className="max-h-[min(24rem,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) scroll-p-1 gap-0 overflow-y-auto overscroll-contain p-1 shadow-lg"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            if (event.isComposing) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (
              event.target instanceof Node &&
              input.current?.parentElement?.contains(event.target)
            )
              event.preventDefault();
          }}
        >
          {groups.map((group) => (
            <div key={group.label} role="group" aria-label={group.label} className="shrink-0">
              <div
                aria-hidden="true"
                className="px-2.5 pt-2 pb-1 font-medium text-muted-foreground"
              >
                {group.label}
              </div>
              {group.status && (
                <div role="status" className="px-2.5 py-2 text-muted-foreground">
                  {group.status}
                </div>
              )}
              {group.matches.map(renderOption)}
            </div>
          ))}
        </PopoverContent>
      </Popover>
    ),
    hint: open && (
      <span aria-hidden="true" className="flex items-center gap-1 text-xs text-muted-foreground">
        <Kbd>
          <ArrowUpIcon />
        </Kbd>
        <Kbd>
          <ArrowDownIcon />
        </Kbd>
        <span className="max-[360px]:hidden">Navigate</span>
        <Kbd className="ml-2">Esc</Kbd> Dismiss
      </span>
    ),
    submit: open && (
      <Button type="submit" className="ml-auto" disabled={!active}>
        {active && "repository" in active
          ? "Browse"
          : suggestions || (active && starts(active))
            ? "Insert"
            : "Run"}{" "}
        <CornerDownLeftIcon />
      </Button>
    ),
  };
}
