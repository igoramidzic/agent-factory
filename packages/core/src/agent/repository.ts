import { z } from "zod";
import {
  repositoryRefSchema,
  repositoryRevisionSchema,
  type DiscoveryRepository,
  type FileCitation,
} from "../api-contract";
import { sensitive } from "../file-safety";
import { inFolder, locate } from "../pipeline/shared-checkout";
import {
  readLimits,
  RepositoryError,
  takesWork,
  type RepositoryDiscovery,
} from "../ports/repository";
import { codebaseIndexTools } from "./codebase-index";
import { errorOutput, type AgentTool, type ConversationOptions, type Place } from "./loop";
import {
  detailOf,
  openSource,
  pathInput,
  readers,
  readingLabels,
  REVISION_CHANGED,
  tracker,
  type Arguments,
  type OpenSource,
  type Reader,
  type Result,
  type Track,
} from "./repository-source";

/** A name that can stand in a citation, `name//path:line`, and in a label. */
const plainName = (name: string, longest: number) =>
  !!name &&
  name.length <= longest &&
  name.trim() === name &&
  !name.includes("//") &&
  !/[\p{Cc}\p{Cf}\x60:]/u.test(name) &&
  !sensitive.test(name);
/** How many repositories beyond the chat's own one turn may open. The index leads to more. */
const OPENED = { found: 5, indexed: 10 };
const repositoryName = z.string().min(1).max(520);
/** Where a call can have the name of a repository from that the chat does not hold. */
const foundBy = ({ codebaseIndex }: ConversationOptions) =>
  "from search_repositories" + (codebaseIndex ? " or the codebase index" : "");

/** One of the chat's repositories as a turn reads it. Its folder is empty when it is the only one. */
export type OpenPlace = OpenSource &
  Pick<Place, "folder" | "repository" | "drafts"> & { id?: string; name: string | undefined };

const joinedParts = (parts: Result[]): Result => ({
  content: parts.map((part) => (typeof part === "string" ? part : part.content)).join("\n"),
  shown: parts.flatMap((part) => (typeof part === "string" ? [] : [part.shown])).join("\n"),
});

/**
 * What one turn can read. Each repository is opened once, with its own cache and draft, and
 * all of them share one budget. Where the chat has several, they are folders side by side, and a
 * call finds the one it is about by its path. Only one that the turn found itself goes by name.
 */
export async function repositoryTools(input: ConversationOptions, firstRead: () => void) {
  const held = input.places ?? [];
  if (
    held.length > 5 ||
    (held.length && !held.some(({ repository }) => repository === input.repository)) ||
    new Set(held.map(({ name }) => name)).size !== held.length ||
    new Set(held.map(({ folder }) => folder)).size !== held.length ||
    held.some(({ name, folder }) => !folder || !plainName(name, 256))
  )
    throw new RepositoryError("unavailable");
  const several = held.length > 0;
  const budget = {
    calls: 0,
    discoveries: 0,
    discoveryLeft: readLimits.discovery,
    remaining: readLimits.output,
    disconnected: false,
  };
  const evidence: FileCitation[] = [];
  const places: OpenPlace[] = await Promise.all(
    several
      ? held.map(async (place) => {
          const { name, folder, repository, drafts } = place;
          const source = await openSource(
            {
              ...input,
              repository,
              drafts,
              // The turn is recorded with the commit of the repository that the chat is recorded in.
              onRevision: repository === input.repository ? input.onRevision : undefined,
            },
            firstRead,
            budget,
            evidence,
            { name, folder, share: held.length },
          );
          return { ...place, ...source };
        })
      : [
          openSource(input, firstRead, budget, evidence).then((source) => ({
            ...source,
            name: input.repositoryName ?? input.setupEnvironment,
            folder: "",
            repository: input.repository!,
            ...(input.drafts && { drafts: input.drafts }),
          })),
        ],
  );
  const working = places.find(({ repository }) => repository === input.repository)!;
  const failed = several && places.find(({ revision }) => !revision);
  if (failed) throw new RepositoryError(failed.failure ?? "unavailable");
  const sources: Pick<OpenSource, "checkReporting">[] = [...places];
  const repositories = input.repository ? places.map(({ repository }) => repository) : [];
  /** For what covers all of them, and for what is about none. */
  const shared = several
    ? tracker(input, budget, evidence, {
        metrics: input.repository?.metrics,
        authorize: () => Promise.all(repositories.map((repository) => repository.authorize())),
        repeats: () => false,
      })
    : working;
  const { track } = shared;
  if (several) sources.push(shared);

  const discovery =
    input.discovery &&
    !input.setupEnvironment &&
    input.reviewEvidence === undefined &&
    !input.publicationRevision &&
    (!input.repository || working.revision)
      ? discoveryTools(
          input.discovery,
          input,
          track,
          new Map(places.flatMap((place) => (place.name ? [[place.name, place]] : []))),
          async (name, entry) => {
            const repository = input.discovery!.access(entry);
            const source = await openSource(
              {
                ...input,
                repository,
                previous: undefined,
                onRevision: undefined,
                drafts: undefined,
              },
              firstRead,
              budget,
              evidence,
              { name, discovery: entry },
            );
            if (source.revision) {
              sources.push(source);
              repositories.push(repository);
            }
            return source;
          },
        )
      : undefined;

  const lookups =
    discovery && input.codebaseIndex
      ? codebaseIndexTools(input.codebaseIndex, track, discovery.offer)
      : undefined;

  /** Reads a path as the chat names it: in the repository of its folder, or in all of them. */
  function readHeld<Name extends Reader>(name: Name, given: Record<string, unknown>) {
    if (!several) return working.read ? working.read(name, given) : undefined;
    const args = readers[name].schema.parse(given) as Arguments<Name>;
    const at = locate(places, args.path);
    if (at) return at.place.read!(name, { ...args, path: at.path });
    if (args.path.replace(/^[./]+$/, "") || name === "read_file")
      return Promise.resolve(errorOutput(noFolder(places, args.path)));
    const detail = detailOf({ ...args, path: "" });
    return track(
      name,
      readingLabels[name](""),
      async (ranges) => {
        // Their names are known without asking any of them.
        if (name === "list_files" && !("recursive" in args && args.recursive)) {
          const content = places.map(({ folder }) => folder + "/").join("\n");
          return { content, shown: content };
        }
        const parts = await Promise.all(
          places.map((place) => place.part!(name, { ...args, path: "" }, places.length)),
        );
        for (const part of parts) ranges.push(...part.ranges);
        return joinedParts(parts.map(({ result }) => result));
      },
      { detail },
    );
  }

  const reading: AgentTool[] = (Object.keys(readers) as Reader[]).map((name) => {
    const { description, schema } = readers[name];
    const found = foundBy(input);
    const repository = input.repository
      ? repositoryName
          .nullable()
          .default(null)
          .describe(
            `Null for ${several ? "the repositories of this chat" : "the one you work in"}, or the exact name of another one ${found}`,
          )
      : repositoryName.describe(`Exact name ${found} in this turn`);
    return {
      name,
      description,
      // A call names a repository only where the turn can find others.
      schema: discovery ? schema.extend({ repository }) : schema,
      async run({ repository: named, ...args }: { repository?: string | null; path?: string }) {
        const source = named ? await discovery?.open(named) : undefined;
        const own = named && places.find((place) => place === source || place.folder === named);
        if (own && several) {
          // Named all the same, which its folder already does.
          const path = args.path ?? "";
          const inside = locate(places, path)?.place === own;
          return readHeld(name, { ...args, path: inside ? path : inFolder(own.folder, path) })!;
        }
        const result = !named || own ? readHeld(name, args) : source?.read?.(name, args);
        return (
          result ?? {
            isError: true,
            content:
              // What went wrong when it was opened, if it was found at all.
              (named ? source : working)?.context ??
              "No repository has that name here. " +
                (input.repository ? `Use null, or the exact name of one ${found}. ` : "") +
                "Search again to find it.",
          }
        );
      },
    };
  });

  return {
    /** The commit of the repository that the chat is recorded in. */
    revision: working.revision,
    failure: working.failure,
    /** The chat's own repositories, each as far as it could be opened. */
    places: input.repository ? places : [],
    several,
    knownPaths: places.flatMap(({ knownPaths = [] }) => knownPaths),
    track,
    evidence,
    repositories,
    discovery,
    indexed: !!lookups,
    tools: [
      ...(working.revision || discovery ? reading : []),
      ...(working.revision ? ownTools(places, track) : []),
      ...(discovery?.tools ?? []),
      ...(lookups ?? []),
    ],
    /** Something was not read because the user has not connected GitLab. */
    disconnected: () => budget.disconnected,
    context: [
      several &&
        input.previous &&
        !places.some(({ revision }) => revision?.sha === input.previous!.revision.sha) &&
        REVISION_CHANGED,
      ...places.map(({ context }) => context),
    ]
      .filter(Boolean)
      .join("\n"),
    exhausted: () =>
      budget.calls >= readLimits.calls ||
      budget.remaining < 256 ||
      repositories.reduce((sum, repo) => sum + (repo.metrics?.providerMs.length ?? 0), 0) >=
        readLimits.requests,
    checkReporting() {
      for (const source of sources) source.checkReporting();
    },
    async checkAccess() {
      if (!several && !input.setupEnvironment && !discovery?.used) return;
      input.signal.throwIfAborted();
      try {
        await Promise.all(repositories.map((r) => r.authorize()));
      } catch (error) {
        input.signal.throwIfAborted();
        const lost = error instanceof RepositoryError && error.code === "disconnected";
        throw new RepositoryError(lost ? error.code : "unavailable");
      }
    },
  };
}

/** What a call is told whose path starts with none of the chat's repositories. */
export const noFolder = (places: readonly { folder: string }[], path: string) =>
  `${JSON.stringify(path)} is in no repository of this chat. A path starts with the folder of its repository: ${places.map(({ folder }) => folder).join(", ")}.`;

/** The tools that are about the chat's own work in its repositories. */
function ownTools(places: OpenPlace[], track: Track): AgentTool[] {
  const [only] = places.length === 1 ? places : [];
  const tools: AgentTool[] = [];
  const drafted = places.filter(({ drafts }) => drafts?.current);
  if (drafted.length) {
    const schema = z.strictObject({
      turn: z.number().int().nonnegative().nullable(),
      path: pathInput.nullable(),
      offset: z.number().int().nonnegative(),
    });
    const definition: AgentTool<z.infer<typeof schema>> = {
      name: "read_diff",
      description:
        "Read the unpublished changes. turn: null for all of them, 0 for the latest edit, or the number of an edit turn. path: one file, " +
        (only ? "" : "the folder of a repository, ") +
        "or null. offset: 0, or the character to continue from.",
      schema,
      run: ({ turn, path, offset }) =>
        track("read_diff", "Read draft changes", async () => {
          const at = path ? locate(drafted, path) : undefined;
          const diffs = await Promise.all(
            (path ? (at ? [at.place] : []) : drafted).map(async ({ folder, drafts }) =>
              (await drafts!.diff(turn))
                .filter((f) => !at?.path || at.path === f.path)
                .map((f) =>
                  [
                    f.status,
                    f.oldPath && inFolder(folder, f.oldPath),
                    inFolder(folder, f.path),
                    "\n",
                    f.diff ?? "[Large diff omitted. Read the proposed file.]",
                  ].join(" "),
                ),
            ),
          );
          const text = diffs.flat().join("\n");
          return (
            (text.slice(offset, offset + 10000) || "No changes here.") +
            (text.length > offset + 10000 ? "\n[More available]" : "")
          );
        }),
    };
    tools.push(definition);
  }
  const ref = repositoryRefSchema.nullable().default(null);
  const schema = only
    ? z.strictObject({ ref })
    : z.strictObject({
        ref,
        folder: z.enum(places.map(({ folder }) => folder)).describe("The folder of its repository"),
      });
  const definition: AgentTool<{ ref: string | null; folder?: string }> = {
    name: "resolve_revision",
    description:
      "Look up the commit of a branch or a full commit ID. Null returns the commit this turn is pinned to. Looking one up never changes the files you read.",
    schema,
    run: ({ ref, folder }) =>
      track("resolve_revision", "Check repository revision", async () => {
        const place = only ?? places.find((place) => place.folder === folder);
        const revision = place?.revision;
        if (!revision) throw new RepositoryError("unavailable");
        if (!ref || ref === revision.ref || ref === revision.sha) return JSON.stringify(revision);
        if (sensitive.test(ref)) throw new RepositoryError("blocked");
        const lookup = repositoryRevisionSchema.parse(await place.repository.resolve(ref));
        return JSON.stringify({ lookup, pinned: revision });
      }),
  };
  return [...tools, definition];
}

/**
 * Finds repositories the chat does not hold. A hit can be read in this turn only, and only the
 * user can turn a proposed one into the chat's working repository.
 */
function discoveryTools(
  directory: RepositoryDiscovery,
  input: ConversationOptions,
  track: Track,
  /** Never opened again at the default branch, which would go around the pin and its draft. */
  pinned: ReadonlyMap<string, OpenSource>,
  openFound: (name: string, entry: DiscoveryRepository) => Promise<OpenSource>,
) {
  const known = new Map<string, DiscoveryRepository>();
  const opened = new Map<string, Promise<OpenSource>>();
  const most = input.codebaseIndex ? OPENED.indexed : OPENED.found;
  let searches = 0;
  let proposed: DiscoveryRepository | undefined;
  const proposals = new Set<string>();
  let asked = false;

  /** What calls and citations name a repository by. Undefined: it has no name that can stand there. */
  function nameOf({ ref, provider, slug }: DiscoveryRepository) {
    const name = ref ? ref.tla + "/" + ref.repo : provider + "/" + slug;
    if (!plainName(name, 520) || sensitive.test(slug)) return;
    const existing = known.get(name);
    if (existing && (existing.provider !== provider || existing.slug !== slug))
      throw new RepositoryError("unavailable");
    return name;
  }
  /** Lets calls name a repository that something else than a search found. */
  function offer({ ref, provider, slug, readOnly }: DiscoveryRepository) {
    const name = nameOf({ ref, provider, slug });
    if (name && !pinned.has(name) && !known.has(name))
      known.set(name, { ref, provider, slug, readOnly });
    return name;
  }

  /** The name in full, where only one repository can be meant by its end. */
  function complete(name: string) {
    if (known.has(name)) return name;
    const end = "/" + name.toLowerCase();
    const [one, ...more] = [...pinned.keys(), ...known.keys()].filter((full) =>
      full.toLowerCase().endsWith(end),
    );
    return one && !more.length ? one : name;
  }

  function open(given: string): Promise<OpenSource> | Partial<OpenSource> | undefined {
    const name = complete(given);
    const own = pinned.get(name);
    if (own) return own;
    const entry = known.get(name);
    if (!entry) return;
    const pending = opened.get(name);
    if (pending) return pending;
    if (opened.size >= most)
      return {
        context: `This turn has opened ${most} repositories, the most it can. Say which ones you did not read.`,
      };
    const source = openFound(name, entry);
    opened.set(name, source);
    return source;
  }
  const tools: AgentTool[] = [
    {
      name: "search_repositories",
      description:
        "Find repositories the user can read, by name or description. An empty query lists them. Returns names and descriptions, no contents. offset: 0, then the returned nextOffset.",
      schema: z.strictObject({
        query: z.string().trim().max(128),
        offset: z.int().min(0).max(200).default(0),
      }),
      run: ({ query, offset }: { query: string; offset: number }) =>
        track(
          "search_repositories",
          "Find repositories",
          async () => {
            if (++searches > 6) throw new RepositoryError("limit");
            if (sensitive.test(query) || /[\p{Cc}\p{Cf}]/u.test(query))
              throw new RepositoryError("blocked");
            const page = await directory.search(query, offset);
            const repositories = [];
            for (const entry of page.repositories) {
              const { ref, provider, slug, readOnly, description } = entry;
              const name = nameOf(entry);
              if (!name || pinned.has(name)) continue;
              known.set(name, { ref, provider, slug, readOnly });
              repositories.push({
                repository: name,
                provider,
                slug: provider === "git" ? undefined : slug,
                ...(readOnly && { push: "no access" }),
                description:
                  description && !sensitive.test(description)
                    ? description.slice(0, 160)
                    : undefined,
              });
            }
            const content = JSON.stringify({
              repositories,
              warning: page.warning,
              more: page.more,
              nextOffset: page.more && offset < 200 ? offset + 20 : undefined,
            });
            const shown = repositories
              .map(({ repository, description }) =>
                [repository, description].filter(Boolean).join(" · "),
              )
              .join("\n");
            return { content, shown: shown || "No repositories found." };
          },
          { detail: { query } },
        ),
    },
  ];
  if (!input.repository && input.canSelectTarget)
    tools.push(
      {
        name: "propose_repository",
        description: input.selectTarget
          ? "Start the change the user asked for in one repository."
          : "Offer the user one repository for the change they asked for. They confirm it to go on. Attaches, edits and runs nothing.",
        schema: z.strictObject({
          repository: repositoryName.describe(`Exact name ${foundBy(input)} in this turn`),
        }),
        run: ({ repository }: { repository: string }) =>
          track(
            "propose_repository",
            input.selectTarget ? "Choose working repository" : "Suggest working repository",
            async () => {
              const entry = known.get(repository);
              proposals.add(repository);
              if (!entry || !takesWork(directory, entry) || proposals.size > 1 || proposed)
                throw new RepositoryError("unavailable");
              const source = await open(repository);
              if (!source?.revision) throw new RepositoryError("unavailable");
              proposed = { ...entry, sha: source.revision.sha };
              return "The user can confirm this repository to continue their request in this chat. No changes yet.";
            },
          ),
      },
      {
        name: "ask_for_repository",
        description:
          "Show the user a repository picker under your reply. Only for a change or test run they asked for when no repository was named or the target stays unclear. Then ask which one in your reply.",
        schema: z.strictObject({}),
        run() {
          asked = true;
          return Promise.resolve({ content: "The picker appears under your reply." });
        },
      },
    );
  return {
    tools,
    open,
    offer,
    most,
    get used() {
      return searches > 0 || known.size > 0;
    },
    get workIn() {
      return proposals.size === 1 ? proposed : undefined;
    },
    /** The request needs a working repository, whether or not one could be proposed. */
    get needsTarget() {
      return asked || proposals.size > 0;
    },
  };
}
