import { z } from "zod";
import type { DiscoveryRepository, FileCitation } from "../api-contract";
import { sensitive } from "../file-safety";
import type { DraftContent } from "../pipeline/drafts";
import {
  readLimits,
  RepositoryError,
  type RepositoryAccess,
  type RepositoryDiscovery,
} from "../ports/repository";
import { codebaseIndexTools } from "./codebase-index";
import type { AgentTool, ConversationOptions } from "./loop";
import { openSource, readers, type OpenSource, type Reader, type Track } from "./repository-source";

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

/**
 * What one turn can read. Each repository is opened once, with its own cache and draft, and
 * all of them share one budget. The tools are the same for every repository: a call names it.
 */
export async function repositoryTools(input: ConversationOptions, firstRead: () => void) {
  const contexts = input.contextRepositories ?? [];
  if (
    contexts.length > 4 ||
    (contexts.length && !input.repository) ||
    new Set(contexts.map((c) => c.name)).size !== contexts.length ||
    contexts.some(({ name }) => !plainName(name, 256))
  )
    throw new RepositoryError("unavailable");
  const budget = {
    calls: 0,
    discoveries: 0,
    discoveryLeft: readLimits.discovery,
    remaining: readLimits.output,
    disconnected: false,
  };
  const evidence: FileCitation[] = [];
  const working = await openSource(input, firstRead, budget, evidence);
  const sources = [working];
  const repositories = input.repository ? [input.repository] : [];
  /** The chat's own repositories, by the names a call can use. */
  const pinned = new Map<string, OpenSource>();
  const workingName = input.repositoryName ?? input.setupEnvironment;
  if (workingName) pinned.set(workingName, working);
  /** Opens another repository. Only the one the chat works in now can change. */
  const openOther = (
    source: { name: string; discovery?: DiscoveryRepository },
    repository: RepositoryAccess,
    draft?: DraftContent,
  ) =>
    openSource(
      {
        ...input,
        repository,
        previous: undefined,
        onRevision: undefined,
        drafts: draft && {
          current: draft,
          editable: false,
          recovery: false,
          diff: () => Promise.resolve([]),
        },
      },
      firstRead,
      budget,
      evidence,
      source,
    );

  const others: Record<string, unknown>[] = [];
  const previews: string[] = [];
  for (const { name, repository, writable, runs, draft } of contexts) {
    if (!working.revision) throw new RepositoryError(working.failure ?? "unavailable");
    // Read with what the chat saved there.
    const source = await openOther({ name }, repository, draft);
    if (!source.revision) throw new RepositoryError(source.failure ?? "unavailable");
    others.push({
      repository: name,
      ...(input.moveTo && { access: writable ? "writable" : runs ? "commands only" : "read-only" }),
      revision: source.revision,
      ...(draft && { draft: draft.files.map((file) => file.path) }),
    });
    if (input.setupEnvironment) previews.push("Repository " + name, source.context ?? "");
    pinned.set(name, source);
    sources.push(source);
    repositories.push(repository);
  }

  const discovery =
    input.discovery &&
    !input.setupEnvironment &&
    input.reviewEvidence === undefined &&
    !input.publicationRevision &&
    (!input.repository || working.revision)
      ? discoveryTools(input.discovery, input, working.track, pinned, async (name, entry) => {
          const access = input.discovery!.access(entry);
          const source = await openOther({ name, discovery: entry }, access);
          if (source.revision) {
            sources.push(source);
            repositories.push(access);
          }
          return source;
        })
      : undefined;

  const lookups =
    discovery && input.codebaseIndex
      ? codebaseIndexTools(input.codebaseIndex, working.track, discovery.offer)
      : undefined;

  /** A call names a repository only where there is more than one to read. */
  const several = contexts.length > 0 || !!discovery;
  const found = foundBy(input);
  const from = [contexts.length && "of this chat", discovery && found].filter(Boolean).join(" or ");
  const repository = input.repository
    ? repositoryName
        .nullable()
        .default(null)
        .describe(`Null for the one you work in, or the exact name of another one ${from}`)
    : repositoryName.describe(`Exact name ${found} in this turn`);
  const reading: AgentTool[] = (Object.keys(readers) as Reader[]).map((name) => {
    const { description, schema } = readers[name];
    return {
      name,
      description,
      schema: several ? schema.extend({ repository }) : schema,
      async run({ repository: named, ...args }: { repository?: string | null }) {
        const source = named ? (pinned.get(named) ?? (await discovery?.open(named))) : working;
        if (source?.read) return source.read(name, args);
        return {
          isError: true,
          content:
            // What went wrong when it was opened, if it was found at all.
            source?.context ??
            "No repository has that name here. " +
              (input.repository ? `Use null, or the exact name of one ${from}.` : "") +
              (discovery ? " Search again to find it." : ""),
        };
      },
    };
  });

  return {
    revision: working.revision,
    base: working.base,
    failure: working.failure,
    knownPaths: working.knownPaths,
    track: working.track,
    evidence,
    repositories,
    discovery,
    indexed: !!lookups,
    tools: [
      ...(working.revision || discovery ? reading : []),
      ...(working.own ?? []),
      ...(discovery?.tools ?? []),
      ...(lookups ?? []),
    ],
    /** Something was not read because the user has not connected GitLab. */
    disconnected: () => budget.disconnected,
    /** The chat's other repositories, as the model is told of them. Their names are data. */
    others,
    context: [working.context, ...previews].join("\n"),
    exhausted: () =>
      budget.calls >= readLimits.calls ||
      budget.remaining < 256 ||
      repositories.reduce((sum, repo) => sum + (repo.metrics?.providerMs.length ?? 0), 0) >=
        readLimits.requests,
    checkReporting() {
      for (const source of sources) source.checkReporting();
    },
    async checkAccess() {
      if (!contexts.length && !input.setupEnvironment && !discovery?.used) return;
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
                readOnly: !!readOnly,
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
          ? "Start the change the user asked for in one writable repository."
          : "Offer the user one writable repository for the change they asked for. They confirm it to go on. Attaches, edits and runs nothing.",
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
              if (!entry || entry.readOnly || proposals.size > 1 || proposed)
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
