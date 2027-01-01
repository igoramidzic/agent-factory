/** What the codebase index finds and how its runs went, in words that say what to do. */

import type { SharedKind } from "@af/core";
import {
  ActivityIcon,
  BanIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  Clock3Icon,
  ContainerIcon,
  FolderGit2Icon,
  OctagonXIcon,
  PackageIcon,
  RadioTowerIcon,
  ServerIcon,
  Table2Icon,
  UnplugIcon,
  WaypointsIcon,
  type LucideIcon,
} from "lucide-react";
import type { RepositoryState, RunOutcome } from "@af/admin-api";
import type { Word } from "./words";

/** The kinds of names that the index finds in the code. */
export const KINDS: Record<
  SharedKind,
  {
    one: string;
    many: string;
    icon: LucideIcon;
    text: string;
    /** What tells one state of it from another, where it is released in several. */
    version?: string;
  }
> = {
  package: {
    one: "Package",
    many: "Packages",
    version: "Version",
    icon: PackageIcon,
    text: "A library that code publishes or builds in.",
  },
  project: {
    one: "Named repository",
    many: "Named repositories",
    icon: FolderGit2Icon,
    text: "A repository that code takes workflows, modules, hooks or settings from, or names by its address.",
  },
  service: {
    one: "Service",
    many: "Services",
    icon: ServerIcon,
    text: "A running program that code calls by its host name.",
  },
  endpoint: {
    one: "Endpoint",
    many: "Endpoints",
    icon: WaypointsIcon,
    text: "A path of an HTTP API. {} stands for a part that changes, such as an ID.",
  },
  topic: {
    one: "Topic",
    many: "Topics",
    icon: RadioTowerIcon,
    text: "A queue or stream that code writes to or reads.",
  },
  table: {
    one: "Table",
    many: "Tables",
    icon: Table2Icon,
    text: "A table or procedure of a database.",
  },
  image: {
    one: "Image",
    many: "Images",
    version: "Tag",
    icon: ContainerIcon,
    text: "A container image that code builds, runs or builds on.",
  },
};

export const ALL_KINDS = Object.keys(KINDS) as SharedKind[];

export const REPOSITORY_WORDS: Record<RepositoryState, Word> = {
  current: {
    label: "Up to date",
    icon: CircleCheckIcon,
    tone: "good",
    text: "Nothing has changed since it was read.",
  },
  waiting: {
    label: "Waiting",
    icon: Clock3Icon,
    tone: "quiet",
    text: "It has changed, or an older version of the job read it. The next run reads it again.",
  },
  unread: {
    label: "Not read yet",
    icon: CircleDashedIcon,
    tone: "quiet",
    text: "It is on the code host, and no run has read it so far.",
  },
  failed: {
    label: "Could not be read",
    icon: OctagonXIcon,
    tone: "bad",
    text: "The last tries to read it failed. What was read before still answers.",
  },
  empty: {
    label: "Empty",
    icon: CircleDashedIcon,
    tone: "quiet",
    text: "It has no commits, so there is nothing to read.",
  },
};

export const RUN_WORDS: Record<RunOutcome, Word> = {
  running: { label: "Running", icon: ActivityIcon, tone: "busy" },
  done: { label: "Done", icon: CircleCheckIcon, tone: "good" },
  partly: {
    label: "Not all done",
    icon: CircleAlertIcon,
    tone: "warn",
    text: "Something could not be listed or read. The rest is up to date.",
  },
  stopped: {
    label: "Stopped",
    icon: BanIcon,
    tone: "quiet",
    text: "Somebody or the platform ended it. What it had read is kept, and the next run goes on.",
  },
  lost: {
    label: "Cut off",
    icon: UnplugIcon,
    tone: "bad",
    text: "Its process went away without a word, often for want of memory. What it had read is kept, and the next run goes on.",
  },
};
