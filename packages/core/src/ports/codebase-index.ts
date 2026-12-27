/** What is known beforehand about all repositories of a group, and the names that tie them. */

import type { DiscoveryRepository } from "../api-contract";

/** What repositories share by name. A link between two of them is a name that both have. */
export const SHARED_KINDS = [
  "package",
  "service",
  "endpoint",
  "topic",
  "table",
  "image",
  "project",
] as const;
export type SharedKind = (typeof SHARED_KINDS)[number];

export interface CodePlace {
  path: string;
  line: number;
}

/** That a repository provides or uses a name. */
export interface RepositoryLink {
  /** The repository, by its ID in the index. */
  repository: string;
  role: "provides" | "uses";
  kind: SharedKind;
  /** As it is written there. */
  name: string;
  /** Such as the version of a package. */
  detail: string;
  /** The first of the files that say so. */
  place?: CodePlace;
  files: number;
}

export interface IndexHit {
  repository: string;
  about: string;
  languages: string[];
  /** The files that fit best, with those of the names they declare that the words are in. */
  files: { path: string; names: { name: string; line: number }[] }[];
  /** When its index was last known to be up to date. */
  asOf: Date;
}

export interface IndexSearch {
  hits: IndexHit[];
  /** How many more repositories fit. */
  more: number;
  /** Shared names that have all of the words, with how many repositories have each. */
  names: { kind: SharedKind; name: string; provides: number; uses: number }[];
  /** Words that are in no repository. */
  unknown: string[];
}

/** Other repositories, those that share the most names with the one that is described first. */
export interface LinkedRepositories {
  /** How many there are. */
  count: number;
  repositories: {
    repository: string;
    /** How many names tie them. */
    count: number;
    /** Some of them, as the repository that uses them has them. */
    links: RepositoryLink[];
  }[];
}

/** Which state of a repository an answer is about. */
export interface IndexedState {
  branch: string | null;
  /** The commit that was read. Null: not yet, or it is empty. */
  sha: string | null;
  asOf: Date;
}

export interface RepositoryDescription extends IndexedState {
  description: string;
  summary: string;
  readme: string;
  topics: string[];
  owners: string[];
  languages: string[];
  frameworks: string[];
  /** What its team says in a catalog file. */
  owner?: string;
  system?: string;
  lifecycle?: string;
  files: number;
  provides: { kind: SharedKind; count: number; links: RepositoryLink[] }[];
  /** Repositories that provide what it uses, and those that use what it provides. */
  uses: LinkedRepositories;
  usedBy: LinkedRepositories;
  /** What it uses that no repository in the index provides. */
  outside: { kind: SharedKind; count: number; links: RepositoryLink[] }[];
}

/** What a change of one repository can reach. */
export interface Dependents extends IndexedState {
  /** Those that use what it provides. */
  direct: LinkedRepositories;
  /** Those that these reach in turn, by what is built into others. The nearest first. */
  indirect: {
    count: number;
    /** `through`: the repository that ties it, by what `link` names. */
    repositories: { repository: string; through: string; link: RepositoryLink }[];
  };
}

/** All that a repository provides and uses of one kind, as far as it fits. */
export interface RepositoryNames extends IndexedState {
  provides: { count: number; links: RepositoryLink[] };
  uses: { count: number; links: RepositoryLink[] };
}

/** A type or function of the code. */
export interface Declaration {
  repository: string;
  name: string;
  place: CodePlace;
}

/** Who has a name, as far as the filter lets them through. */
export interface NameReferences {
  /** How many repositories provide or use it, whatever the filter leaves out. */
  repositories: number;
  /** `count`: repositories. The first of them are in `links`, once for each kind of name. */
  provides: { count: number; links: RepositoryLink[] };
  uses: { count: number; links: RepositoryLink[] };
  /** The versions or the like that are used, with how many repositories use each. Unfiltered. */
  details: { detail: string; count: number }[];
  declared: { count: number; places: Declaration[] };
  /** Repositories whose text has the name, and the files that do. */
  mentioned: { count: number; repositories: { repository: string; files: number; path: string }[] };
  /** When nothing has the name: names that have all of its words. */
  close: string[];
}

/** The index as one user sees it. What they may not read is in no answer and in no number. */
export interface CodebaseIndex {
  /** The repositories in it that they may read, by their ID in the index. */
  repositories(): Promise<ReadonlyMap<string, DiscoveryRepository>>;
  search(query: string): Promise<IndexSearch>;
  describe(repository: string): Promise<RepositoryDescription | undefined>;
  names(repository: string, kind: SharedKind): Promise<RepositoryNames | undefined>;
  dependents(repository: string): Promise<Dependents | undefined>;
  /** `filter`: only what has this text in its name, version, path or repository. */
  references(name: string, filter?: string): Promise<NameReferences>;
}
