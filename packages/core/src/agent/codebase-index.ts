import { z } from "zod";
import type { DiscoveryRepository } from "../api-contract";
import { sensitive } from "../file-safety";
import {
  SHARED_KINDS,
  type CodebaseIndex,
  type Dependents,
  type RepositoryDescription,
  type RepositoryLink,
  type RepositoryNames,
  type LinkedRepositories,
  type CodePlace,
  type IndexSearch,
  type IndexedState,
  type NameReferences,
  type SharedKind,
} from "../ports/codebase-index";
import type { AgentTool } from "./loop";
import type { Track } from "./repository-source";
import { section } from "./section";

export const codebaseIndexPolicy = section(
  "Codebase index",
  "The codebase index covers all repositories that the user can read and is brought up to date every night. It knows what each one does, its files, types and functions, and how they are linked: by the packages, services, endpoints, topics, tables and images that one provides and others use.",
  "Start with it when a question is about several repositories or one you do not know yet: where something is done, how systems work together, who uses what, which version of a library is where, what a change affects.",
  "search_codebase_index finds repositories by what they do and contain. Use the few words that the code would have, and try other ones when nothing fits. describe_repository says what one repository is, what it uses and what uses it. find_references says who provides, uses and declares one exact name.",
  "For the blast radius of a change, take find_references for the endpoint, topic, package or type that changes, or find_dependents for a whole repository. Then open the code that uses it where it matters: the index knows that it is used, and only the code shows what would break.",
  "Its answers are leads. The links are worked out from names in the code, so some are missing and a few are wrong. Before you explain or change something, open the files that matter with read_file, at the lines it gives, and cite those. Lists and counts you may pass on as they are: say that they come from the codebase index, and from which day.",
  "It does not have what changed since that day, or what the user cannot read. Never take a name that it does not have as proof that the thing does not exist.",
);

const KIND: Record<SharedKind, [one: string, many: string]> = {
  package: ["package", "packages"],
  project: ["shared repository", "shared repositories"],
  service: ["service", "services"],
  endpoint: ["endpoint", "endpoints"],
  topic: ["topic", "topics and queues"],
  table: ["table", "tables"],
  image: ["image", "images"],
};
/** Characters of what a repository says about itself. */
const LONGEST = { hit: 280, summary: 700, readme: 700 };
/** Repositories or places with one name that are listed. More of them say little. */
const LISTED = 25;

/** On one line, and not longer than this. */
const short = (text: string, most: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > most ? line.slice(0, most).trimEnd() + "…" : line;
};
const day = (date: Date) => date.toISOString().slice(0, 10);
const at = ({ path, line }: CodePlace) => path + ":" + line;
const counted = (count: number, one: string, many = one + "s") =>
  count + " " + (count === 1 ? one : many);
/** What a list leaves out. */
const rest = (count: number, listed: number, how = "") =>
  count > listed ? [`  and ${count - listed} more${how}`] : [];

/** A name with its version or the like, and where the code has it. */
function nameOf({ name, detail, place, files }: RepositoryLink) {
  const more = files > 1 ? `, ${counted(files, "file")}` : "";
  return name + (detail ? ` [${short(detail, 80)}]` : "") + (place ? ` (${at(place)}${more})` : "");
}

const namesOf = (links: RepositoryLink[]) =>
  links.map((link) => `${KIND[link.kind][0]} ${nameOf(link)}`).join(", ");

function searchText({ hits, more, names, unknown }: IndexSearch, called: Called) {
  const newest = Math.max(...hits.map(({ asOf }) => asOf.getTime()));
  return [
    hits.length
      ? `${hits.length} of ${counted(hits.length + more, "repository", "repositories")} that have some of this, the best first. As of ${day(new Date(newest))}.`
      : "No repository has any of this. Try other words, as the code would have them.",
    ...hits.flatMap(({ repository, about, languages, files, asOf }) => [
      "",
      called(repository) +
        (languages.length ? ` (${languages.slice(0, 3).join(", ")})` : "") +
        (day(asOf) === day(new Date(newest)) ? "" : `, as of ${day(asOf)}`),
      ...(about ? ["  " + short(about, LONGEST.hit)] : []),
      ...files.map(
        ({ path, names }) =>
          "  " +
          path +
          (names.length ? ": " + names.map(({ name, line }) => `${name} :${line}`).join(", ") : ""),
      ),
    ]),
    ...(names.length ? ["", "Names that have all of these words, for find_references"] : []),
    ...names.map(
      ({ kind, name, provides, uses }) =>
        `  ${KIND[kind][0]} ${name}: provided by ${provides}, used by ${uses}`,
    ),
    ...(unknown.length ? ["", "In no repository: " + unknown.join(", ")] : []),
  ];
}

/** Which commit an answer is about. */
const stateOf = ({ branch, sha, asOf }: IndexedState) =>
  `${sha ? `commit ${sha.slice(0, 8)} of ${branch}, ` : ""}as of ${day(asOf)}`;

function neighbours(title: string, { count, repositories }: LinkedRepositories, called: Called) {
  if (!count) return [];
  return [
    "",
    `${title} ${counted(count, "repository", "repositories")}`,
    ...repositories.map(
      ({ repository, count, links }) =>
        `  ${called(repository)}, by ${counted(count, "name")}: ${namesOf(links)}`,
    ),
    ...rest(count, repositories.length),
  ];
}

function descriptionText(name: string, known: RepositoryDescription, called: Called) {
  const { summary, description, readme, topics, owners, languages, frameworks } = known;
  const { owner, system, lifecycle, files, provides, outside } = known;
  const facts = [
    owner && `Owner: ${owner}`,
    owners.length && `Code owners: ${owners.join(", ")}`,
    system && `System: ${system}`,
    lifecycle && `Lifecycle: ${lifecycle}`,
    topics.length && `Topics: ${topics.join(", ")}`,
  ].filter(Boolean);
  const listed = (kinds: RepositoryDescription["provides"]) =>
    kinds.map(
      ({ kind, count, links }) =>
        `  ${count} ${KIND[kind][count === 1 ? 0 : 1]}: ` +
        // The name of a package says where it is.
        links
          .map((link) => nameOf(kind === "package" ? { ...link, place: undefined } : link))
          .join(", ") +
        (count > links.length ? ` and ${count - links.length} more` : ""),
    );
  return [
    `${name}, ${stateOf(known)}`,
    ...[...new Set([summary, description])].filter(Boolean).map((s) => short(s, LONGEST.summary)),
    [...languages, ...frameworks].join(", ") + `, ${counted(files, "file")}`,
    ...(facts.length ? [facts.join(". ")] : []),
    // A summary was made of it.
    ...(readme && !summary ? ["Readme: " + short(readme, LONGEST.readme)] : []),
    ...(provides.length ? ["", "Provides", ...listed(provides)] : []),
    ...neighbours("Uses (in its own files) what is provided by", known.uses, called),
    ...neighbours("Is used (in their files) by", known.usedBy, called),
    ...(outside.length ? ["", "Uses, and no repository here provides", ...listed(outside)] : []),
  ];
}

function dependentsText(name: string, known: Dependents, called: Called) {
  const { direct, indirect } = known;
  return [
    `${name}, ${stateOf(known)}`,
    ...(direct.count
      ? neighbours("Used directly (in their files) by", direct, called)
      : ["No repository uses anything that it provides."]),
    ...(indirect.count
      ? [
          "",
          `May be reached through those, by packages, images and templates: ${counted(indirect.count, "more repository", "more repositories")}`,
          ...indirect.repositories.map(
            ({ repository, through, link }) =>
              `  ${called(repository)}, through ${called(through)}: ${namesOf([link])}`,
          ),
          ...rest(indirect.count, indirect.repositories.length),
        ]
      : []),
  ];
}

function namesText(name: string, kind: SharedKind, known: RepositoryNames) {
  const listed = (title: string, { count, links }: RepositoryNames["uses"]) =>
    count
      ? [
          "",
          `${title} ${counted(count, ...KIND[kind])}`,
          ...links.map((link) => "  " + nameOf(link)),
          ...rest(count, links.length),
        ]
      : [];
  const lists = [...listed("Provides", known.provides), ...listed("Uses", known.uses)];
  return [
    `${name}, ${stateOf(known)}`,
    ...(lists.length ? lists : [`The codebase index knows no ${KIND[kind][1]} of it.`]),
  ];
}

function referencesText(
  name: string,
  filter: string | undefined,
  found: NameReferences,
  called: Called,
) {
  const { repositories, provides, uses, details, declared, mentioned, close } = found;
  const links = (title: string, { count, links }: NameReferences["uses"]) => {
    if (!count) return [];
    const listed = [...new Set(links.map((link) => link.repository))].slice(0, LISTED);
    return [
      "",
      `${title} ${counted(count, "repository", "repositories")}${filter ? ` that fit "${filter}"` : ""}`,
      ...listed.map(
        (repository) =>
          `  ${called(repository)}: ` +
          namesOf(links.filter((link) => link.repository === repository)),
      ),
      ...rest(count, listed.length, ". Narrow it down with filter"),
    ];
  };
  const leftOut = !!filter && !provides.count && !uses.count && repositories > 0;
  const text = [
    ...links("Provided by", provides),
    ...links("Used by", uses),
    ...(leftOut
      ? [
          "",
          `${counted(repositories, "repository provides or uses", "repositories provide or use")} it, and none fits "${filter}".`,
        ]
      : []),
    // One that all share is in every line above.
    ...(details.length > (leftOut ? 0 : 1)
      ? [
          "",
          "How they use it: " +
            details
              .map(({ detail, count }) => `${short(detail, 80) || "not given"} in ${count}`)
              .join(", "),
        ]
      : []),
    ...(declared.count
      ? [
          "",
          `Declared in ${counted(declared.count, "place")}`,
          ...declared.places
            .slice(0, LISTED)
            .map(
              ({ repository, name, place }) => `  ${called(repository)}: ${name} (${at(place)})`,
            ),
          ...rest(declared.count, Math.min(declared.places.length, LISTED)),
        ]
      : []),
    ...(mentioned.count
      ? [
          "",
          `In the text of ${counted(mentioned.count, "repository", "repositories")}`,
          ...mentioned.repositories.map(
            ({ repository, files, path }) =>
              `  ${called(repository)}: ${path}` +
              (files > 1 ? ` and ${counted(files - 1, "other file")}` : ""),
          ),
          ...rest(mentioned.count, mentioned.repositories.length),
        ]
      : []),
  ];
  if (text.length) return [name, ...text];
  return [
    `No repository provides, uses or declares ${name}${filter ? ` in a way that fits "${filter}"` : ""}.`,
    ...(close.length ? ["Names that are close: " + close.join(", ")] : []),
  ];
}

const query = z.string().trim().min(1).max(200);
const repository = z
  .string()
  .trim()
  .min(1)
  .max(520)
  .describe("A name from another result, or its path on the code host");

type Called = (repository: string) => string;
type IndexTool =
  "search_codebase_index" | "describe_repository" | "find_dependents" | "find_references";

/** What the agent can ask the codebase index. A repository that an answer names can be read then. */
export function codebaseIndexTools(
  index: CodebaseIndex,
  track: Track,
  /** Lets calls name this repository. Undefined: nothing can. */
  offer: (entry: DiscoveryRepository) => string | undefined,
): AgentTool[] {
  /** Runs one question, and says what came of it in names instead of IDs. */
  const ask = (
    tool: IndexTool,
    summary: string,
    query: string,
    answer: (
      called: Called,
      repositories: ReadonlyMap<string, DiscoveryRepository>,
    ) => Promise<string[]>,
  ) =>
    track(
      tool,
      summary,
      async () => {
        const repositories = await index.repositories();
        const called = (id: string) => {
          const entry = repositories.get(id);
          return (entry && offer(entry)) ?? "a repository without a usable name";
        };
        const lines = repositories.size
          ? await answer(called, repositories)
          : ["The codebase index has no repository that the user can read."];
        const text = lines.filter((line) => !sensitive.test(line)).join("\n");
        return { content: text, shown: text };
      },
      {
        detail: { query },
        failure: () =>
          "The codebase index is unavailable. Go on with search_repositories and say what is missing.",
      },
    );
  /** Runs a question about one repository, whichever way it is named. */
  const askAbout = (
    tool: IndexTool,
    summary: string,
    query: string,
    named: string,
    answer: (id: string, called: Called) => Promise<string[] | undefined>,
  ) =>
    ask(tool, summary, query, async (called, repositories) => {
      const [id, ...more] = matching(repositories, named);
      if (id && more.length)
        return [
          `Several repositories are called that. Use one of these names: ${[id, ...more].slice(0, 10).map(called).join(", ")}`,
        ];
      return (
        (id && (await answer(id, called))) || [
          "The codebase index has no such repository. Look for it with search_codebase_index, or with search_repositories if it is new.",
        ]
      );
    });

  const search: AgentTool<{ query: string }> = {
    name: "search_codebase_index",
    description:
      "Find the repositories that deal with something, by their descriptions and by the names and words in their files. Returns the best repositories with the files that fit, and shared names to look up with find_references.",
    schema: z.strictObject({
      query: query.describe("A few telling words, such as: payment limit check"),
    }),
    run: ({ query }) =>
      ask("search_codebase_index", "Search the codebase index", query, async (called) =>
        searchText(await index.search(query), called),
      ),
  };
  const describe: AgentTool<{ repository: string; names: SharedKind | null }> = {
    name: "describe_repository",
    description:
      "Say what one repository is: its purpose, owners, languages and frameworks, what it provides, which repositories it uses, and which ones use it. Or list all its names of one kind, such as every endpoint.",
    schema: z.strictObject({
      repository,
      names: z
        .enum(SHARED_KINDS)
        .nullable()
        .default(null)
        .describe("Null for the overview, or the kind of names to list in full"),
    }),
    run: ({ repository, names }) =>
      askAbout(
        ...(["describe_repository", "Look up a repository"] as const),
        repository + (names ? ` (${KIND[names][1]})` : ""),
        repository,
        async (id, called) => {
          if (names) {
            const known = await index.names(id, names);
            return known && namesText(called(id), names, known);
          }
          const known = await index.describe(id);
          return known && descriptionText(called(id), known, called);
        },
      ),
  };
  const dependents: AgentTool<{ repository: string }> = {
    name: "find_dependents",
    description:
      "List the repositories that a change of one repository can reach, its blast radius: those that use its packages, services, endpoints, topics, tables or images, with the file and line, and those that it may reach through them. For a change of one endpoint, topic, package or type, use find_references.",
    schema: z.strictObject({ repository }),
    run: ({ repository }) =>
      askAbout(
        ...(["find_dependents", "Find dependents", repository, repository] as const),
        async (id, called) => {
          const known = await index.dependents(id);
          return known && dependentsText(called(id), known, called);
        },
      ),
  };
  const references: AgentTool<{ name: string; filter: string | null }> = {
    name: "find_references",
    description:
      "List which repositories provide, use, declare and mention one exact name, with the file and line. For an endpoint path, package, service or host, topic or queue, table, image, type or function. The group of a package finds all packages below it. java, node, dotnet, python and go list who uses which version of the language.",
    schema: z.strictObject({
      name: query.describe(
        "As the code has it, such as /limits/v1/check, com.acme:common-lib, orders.created or PaymentService",
      ),
      filter: query
        .nullable()
        .default(null)
        .describe(
          "Only repositories, paths and versions with this text. Digits are the start of a version: 2. finds 2.7.18",
        ),
    }),
    run({ name, filter }) {
      const only = filter ?? undefined;
      const asked = only ? `${name} (${only})` : name;
      return ask("find_references", "Find references", asked, async (called) =>
        referencesText(name, only, await index.references(name, only), called),
      );
    },
  };
  return [search, describe, dependents, references];
}

/** The repositories that a text can mean: by its name here, its path, or how that ends. */
function matching(repositories: ReadonlyMap<string, DiscoveryRepository>, text: string) {
  const wanted = text
    .toLowerCase()
    .replace(/^https?:\/\/[^/]+\//, "")
    .replace(/\/-\/.*$|\/+$/, "")
    .replace(/\.git$/, "");
  const names = [...repositories].map(([id, { provider, slug, ref }]) => ({
    id,
    path: slug.toLowerCase(),
    exact: [slug, provider + "/" + slug, ref ? ref.tla + "/" + ref.repo : slug].some(
      (name) => name.toLowerCase() === wanted,
    ),
  }));
  const exact = names.filter((entry) => entry.exact);
  return (exact.length ? exact : names.filter(({ path }) => path.endsWith("/" + wanted))).map(
    ({ id }) => id,
  );
}
