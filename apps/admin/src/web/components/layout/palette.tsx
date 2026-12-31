import { SearchIcon } from "lucide-react";
import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { useNavigate } from "react-router";
import type { Found } from "@af/admin-api";
import { HostIcon, KindIcon, Slug } from "@/components/code";
import { ICONS } from "@/components/layout/navigation";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Written } from "@/components/written";
import { useApi } from "@/lib/api";
import { useApp } from "@/lib/app-info";
import { count } from "@/lib/format";
import { to } from "@/lib/links";
import { isThere, SECTIONS, type Entry as Place } from "@/lib/places";

type Listed = Place & { group: string };
/** Each with the names of what it is in. */
const PAGES = [
  { label: "Overview", to: to.overview, group: "", icon: ICONS.home },
  ...SECTIONS.flatMap(({ area, ...section }) => {
    const below = (entries: Place[], group: string, within?: Place): Listed[] =>
      entries.flatMap((entry) => {
        // Where a page is not there, those below it are not either.
        const evaluator = entry.evaluator ?? within?.evaluator;
        return [
          { ...entry, group, evaluator },
          ...below(entry.entries ?? [], `${group} › ${entry.label}`, { ...entry, evaluator }),
        ];
      });
    return [{ ...section, group: "" } as Listed, ...below(section.entries, section.label)].map(
      (page) => ({
        ...page,
        icon: ICONS[area],
      }),
    );
  }),
];
const TYPING_MS = 150;

interface Entry {
  to: string;
  heading: string;
  icon: ReactNode;
  label: ReactNode;
  hint?: string;
}

/** Jumps to a page, a repository or a name by typing a part of it. */
export function Palette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="gap-0 overflow-hidden p-0 sm:max-w-2xl"
      >
        <DialogTitle className="sr-only">Go to</DialogTitle>
        <Finder onGo={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function Finder({ onGo }: { onGo: () => void }) {
  const [typed, setTyped] = useState("");
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const list = useId();
  const navigate = useNavigate();
  const app = useApp();
  useEffect(() => {
    const timer = setTimeout(() => setText(typed.trim()), TYPING_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const { data, error, isFetching } = useApi<Found>("/index/find", { text }, { enabled: !!text });
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const pages: Entry[] = PAGES.filter(
    (page) =>
      isThere(page, app) &&
      words.every((word) => `${page.group} ${page.label}`.toLowerCase().includes(word)),
  ).map(({ to, label, group, icon: Icon }) => ({
    to,
    heading: "Pages",
    icon: <Icon aria-hidden="true" className="size-4 text-muted-foreground" />,
    label,
    hint: group,
  }));
  const known = text ? data : undefined;
  const found: Entry[] = [
    ...pages,
    ...(known?.repositories ?? []).map((repository) => ({
      to: to.repository(repository.id),
      heading: "Repositories",
      icon: <HostIcon provider={repository.provider} />,
      label: <Slug>{repository.slug}</Slug>,
    })),
    ...(known?.names ?? []).map((name) => ({
      to: to.name(name),
      heading: "Names",
      icon: <KindIcon kind={name.kind} />,
      label: <Written>{name.name}</Written>,
      hint: `in ${count(name.repositories, "repository", "repositories")}`,
    })),
  ];
  const none = !found.length;
  const settled = !isFetching && text === typed.trim();
  // The lists look further than names, and have room for all that they find.
  if (text && !error && (!none || settled))
    found.push(
      ...[
        { to: to.repositories({ q: text }), label: `Repositories about “${text}”` },
        { to: to.names({ q: text }), label: `All names with “${text}”` },
      ].map((entry) => ({
        ...entry,
        heading: "More",
        icon: <SearchIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />,
      })),
    );
  const at = Math.min(active, found.length - 1);

  const go = (entry: Entry | undefined) => {
    if (!entry) return;
    onGo();
    void navigate(entry.to);
  };
  function onKeyDown(event: KeyboardEvent) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (event.key === "Enter") go(found[at]);
    else if (step && found.length) setActive((at + step + found.length) % found.length);
    else return;
    event.preventDefault();
  }

  return (
    <>
      <div className="flex items-center gap-2 border-b px-4">
        <SearchIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls={list}
          aria-activedescendant={at >= 0 ? `${list}-${at}` : undefined}
          aria-label="Go to a page, repository or name"
          placeholder="A page, repository, package, endpoint…"
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
      </div>
      <div
        id={list}
        role="listbox"
        aria-label="Found"
        className="max-h-[60dvh] min-h-0 overflow-y-auto py-1 [scrollbar-width:none]"
      >
        {none && (
          <p role="status" className="px-4 py-6 text-center text-muted-foreground">
            {error
              ? "The codebase index cannot be searched right now."
              : settled
                ? "Nothing has this in its name."
                : "Looking…"}
          </p>
        )}
        {found.map((entry, index) => (
          <div key={entry.to} role="presentation">
            {entry.heading !== found[index - 1]?.heading && (
              <div
                role="presentation"
                className="px-4 pt-2 pb-1 text-[0.75rem] font-medium text-muted-foreground"
              >
                {entry.heading}
              </div>
            )}
            <div
              id={`${list}-${index}`}
              role="option"
              aria-selected={index === at}
              ref={(element) => {
                if (index === at) element?.scrollIntoView({ block: "nearest" });
              }}
              onPointerMove={() => setActive(index)}
              onClick={() => go(entry)}
              className="flex cursor-pointer items-center gap-2.5 px-4 py-1.5 aria-selected:bg-accent"
            >
              {entry.icon}
              <span className="min-w-0 flex-1">{entry.label}</span>
              {entry.hint && (
                <span className="shrink-0 text-muted-foreground max-sm:hidden">{entry.hint}</span>
              )}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
