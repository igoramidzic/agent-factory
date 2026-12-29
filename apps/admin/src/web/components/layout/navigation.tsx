import {
  ActivityIcon,
  ChartColumnIcon,
  FlaskConicalIcon,
  FolderGit2Icon,
  GitPullRequestIcon,
  LayoutDashboardIcon,
  ListOrderedIcon,
  MessageSquareTextIcon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  ShieldAlertIcon,
  TagsIcon,
  ThumbsUpIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { Link, useLocation } from "react-router";
import type { Area } from "@af/admin-api";
import { SEARCH_KEYS } from "@/lib/keys";
import { useOverview } from "@/lib/overview";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";

interface Entry {
  label: string;
  to: string;
  icon: LucideIcon;
  /** Pages that belong to it, besides its own. */
  also?: RegExp;
}

export const OVERVIEW: Entry = { label: "Overview", to: to.overview, icon: LayoutDashboardIcon };
export const GROUPS: { area: Area; label: string; entries: Entry[] }[] = [
  {
    area: "index",
    label: "Codebase index",
    entries: [
      {
        label: "Repositories",
        to: to.repositories(),
        icon: FolderGit2Icon,
        also: /^\/index\/repositories\//,
      },
      { label: "Names", to: to.names(), icon: TagsIcon, also: /^\/index\/name$/ },
      { label: "What a chat gets", to: to.answers(), icon: MessageSquareTextIcon },
      { label: "Runs", to: to.runs, icon: RefreshCwIcon },
      { label: "Settings", to: to.indexSettings, icon: SettingsIcon },
    ],
  },
  {
    area: "reviews",
    label: "Auto review",
    entries: [
      { label: "Queue", to: to.queue, icon: ListOrderedIcon },
      {
        label: "Reviews",
        to: to.reviews(),
        icon: GitPullRequestIcon,
        also: /^\/reviews\/request\//,
      },
      { label: "Findings", to: to.findings(), icon: ShieldAlertIcon },
      { label: "Feedback", to: to.feedback, icon: ThumbsUpIcon },
      { label: "Usage", to: to.reviewUsage, icon: ChartColumnIcon },
      { label: "Failures", to: to.reviewFailures, icon: TriangleAlertIcon },
      { label: "Repositories", to: to.watchedRepositories, icon: FolderGit2Icon },
      {
        label: "Experiments",
        to: to.experiments(),
        icon: FlaskConicalIcon,
        also: /^\/reviews\/experiments\//,
      },
      { label: "Settings", to: to.reviewSettings, icon: SettingsIcon },
    ],
  },
  {
    area: "chats",
    label: "Chats",
    entries: [
      { label: "Activity", to: to.chats, icon: ActivityIcon },
      { label: "Usage", to: to.usage, icon: ChartColumnIcon },
      { label: "Failures", to: to.chatFailures, icon: TriangleAlertIcon },
    ],
  },
];

const ITEM =
  "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 px-2 text-left text-xs outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset";
const CURRENT =
  "aria-[current]:bg-foreground/[0.08] aria-[current]:font-medium aria-[current]:shadow-[inset_2px_0_0_var(--foreground)]";

function Item({ entry, onGo }: { entry: Entry; onGo?: () => void }) {
  const { label, to, icon: Icon, also } = entry;
  const { pathname } = useLocation();
  return (
    <Link
      to={to}
      onClick={onGo}
      className={cn(ITEM, CURRENT)}
      aria-current={pathname === to || also?.test(pathname) ? "page" : undefined}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate">{label}</span>
    </Link>
  );
}

/** Where one can go. A part that needs a look has a mark. */
export function Navigation({ onSearch, onGo }: { onSearch: () => void; onGo?: () => void }) {
  const { items } = useOverview();
  return (
    <nav aria-label="Pages" className="grid gap-4 p-2">
      <div className="grid gap-px">
        <button type="button" onClick={onSearch} className={cn(ITEM, "group/search")}>
          <SearchIcon aria-hidden="true" className="size-4 shrink-0" />
          <span className="flex-1">Go to…</span>
          <kbd className="font-sans text-[0.75rem] text-muted-foreground opacity-0 group-hover/search:opacity-100 group-focus-visible/search:opacity-100">
            {SEARCH_KEYS}
          </kbd>
        </button>
        <Item entry={OVERVIEW} onGo={onGo} />
      </div>
      {GROUPS.map(({ area, label, entries }) => {
        const mine = items.filter((item) => item.area === area);
        return (
          <div key={area} role="group" aria-label={label} className="grid gap-px">
            <h2 className="flex items-center gap-1.5 px-2 pb-1 text-[0.75rem] font-medium text-muted-foreground">
              {label}{" "}
              {mine.length > 0 && (
                <span
                  title="Something here needs a look. See the overview."
                  className={cn(
                    "size-1.5",
                    mine.some(({ tone }) => tone === "bad") ? "bg-negative" : "bg-warning",
                  )}
                >
                  <span className="sr-only">needs a look</span>
                </span>
              )}
            </h2>
            {entries.map((entry) => (
              <Item key={entry.to} entry={entry} onGo={onGo} />
            ))}
          </div>
        );
      })}
    </nav>
  );
}
