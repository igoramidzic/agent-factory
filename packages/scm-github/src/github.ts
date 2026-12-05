import { createAppAuth } from "@octokit/auth-app";
import { Octokit } from "@octokit/rest";
import type {
  CloneAccess,
  FileChange,
  OpenPullRequestInput,
  PublishBranchInput,
  PullRequest,
  RepoInfo,
  ReviewerRequestResult,
  ScmProvider,
} from "@af/core";

export type GitHubScmOptions = {
  auth: { kind: "token"; token: string } | { kind: "app"; appId: string; privateKey: string };
  /** read-only: `canWrite` is false and every write method throws. */
  mode: "read-write" | "read-only";
  /** Defaults to https://api.github.com; set for GitHub Enterprise Server. */
  apiUrl?: string;
  fetch?: typeof fetch;
};

export class ScmError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ScmError";
    this.status = status;
  }
}

const DEFAULT_API_URL = "https://api.github.com";
const BLOB_CONCURRENCY = 5;
// Installation tokens live an hour; refresh well before so a long clone never races expiry.
const TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;
const SLUG_PATTERN = /^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)$/;

type Permissions = Record<string, "read" | "write">;
const READ_PERMISSIONS: Permissions = { contents: "read" };
const WRITE_PERMISSIONS: Permissions = { contents: "write", pull_requests: "write" };

interface Repo {
  owner: string;
  name: string;
}

function parseSlug(slug: string): Repo {
  const match = SLUG_PATTERN.exec(slug);
  const owner = match?.[1];
  const name = match?.[2];
  if (!owner || !name || name === "." || name === ".." || name.endsWith(".git")) {
    throw new ScmError(`Invalid repository slug "${slug}": expected "owner/name".`);
  }
  return { owner, name };
}

/** api.github.com -> github.com; GHES https://host/api/v3 -> https://host. */
function webOrigin(apiUrl: string): string {
  const url = new URL(apiUrl);
  const host = url.hostname === "api.github.com" ? "github.com" : url.host;
  return `${url.protocol}//${host}`;
}

function statusOf(error: unknown): number | undefined {
  if (typeof error === "object" && error !== null && "status" in error) {
    const status = error.status;
    return typeof status === "number" ? status : undefined;
  }
  return undefined;
}

function messageOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "response" in error) {
    const data = (error as { response?: { data?: unknown } }).response?.data;
    if (typeof data === "object" && data !== null && "message" in data) {
      const message = data.message;
      if (typeof message === "string") return message;
    }
  }
  return error instanceof Error ? error.message : String(error);
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export function createGitHubScm(options: GitHubScmOptions): ScmProvider {
  const apiUrl = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, "");
  const origin = webOrigin(apiUrl);
  const canWrite = options.mode === "read-write";

  const requestOptions = options.fetch ? { fetch: options.fetch } : {};
  const baseConfig = { baseUrl: apiUrl, request: requestOptions };
  const unauthenticated = new Octokit(baseConfig);

  // Installation tokens are scoped to one repo and one permission set, and cached on both.
  const tokenCache = new Map<string, { token: string; expiresAt: number }>();
  const installationIds = new Map<string, number>();
  const appAuth =
    options.auth.kind === "app"
      ? createAppAuth({
          appId: options.auth.appId,
          privateKey: options.auth.privateKey,
          request: unauthenticated.request,
        })
      : null;

  async function tokenFor(repo: Repo, permissions: Permissions): Promise<string> {
    // A PAT or fine-grained token cannot be down-scoped at use time, so the same token
    // serves clone and write; only app auth gets per-operation least privilege.
    if (options.auth.kind === "token") return options.auth.token;
    if (!appAuth) throw new ScmError("GitHub App auth is not configured.");

    const key = `${repo.owner}/${repo.name}|${JSON.stringify(permissions)}`.toLowerCase();
    const cached = tokenCache.get(key);
    if (cached && cached.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()) return cached.token;

    try {
      let installationId = installationIds.get(`${repo.owner}/${repo.name}`.toLowerCase());
      if (installationId === undefined) {
        const jwt = await appAuth({ type: "app" });
        const response = await unauthenticated.request("GET /repos/{owner}/{repo}/installation", {
          owner: repo.owner,
          repo: repo.name,
          headers: { authorization: `bearer ${jwt.token}` },
        });
        installationId = response.data.id;
        installationIds.set(`${repo.owner}/${repo.name}`.toLowerCase(), installationId);
      }
      const auth = await appAuth({
        type: "installation",
        installationId,
        repositoryNames: [repo.name],
        permissions,
        // We cache per permission set ourselves; the library's cache is keyed differently.
        refresh: true,
      });
      tokenCache.set(key, {
        token: auth.token,
        expiresAt: auth.expiresAt ? Date.parse(auth.expiresAt) : Date.now() + 55 * 60_000,
      });
      return auth.token;
    } catch (error) {
      throw new ScmError(
        `Could not get a GitHub App installation token for ${repo.owner}/${repo.name}: ${messageOf(error)}`,
        statusOf(error),
        { cause: error },
      );
    }
  }

  async function client(repo: Repo, permissions: Permissions): Promise<Octokit> {
    const token = await tokenFor(repo, permissions);
    return new Octokit({ ...baseConfig, auth: token });
  }

  async function call<T>(operation: string, repo: Repo, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ScmError) throw error;
      // Octokit error messages can echo request details; use only the API's own message.
      throw new ScmError(
        `GitHub ${operation} failed for ${repo.owner}/${repo.name}: ${messageOf(error)}`,
        statusOf(error),
        { cause: error },
      );
    }
  }

  function requireWrite(operation: string): void {
    if (!canWrite) {
      throw new ScmError(
        `GitHub adapter is configured read-only; ${operation} is not allowed. Use mode "read-write" to publish.`,
      );
    }
  }

  async function publishBranch(slug: string, input: PublishBranchInput) {
    requireWrite("publishBranch");
    const repo = parseSlug(slug);
    const { owner, name: repoName } = repo;
    const octokit = await client(repo, WRITE_PERMISSIONS);

    return call("publishBranch", repo, async () => {
      const base = await octokit.request("GET /repos/{owner}/{repo}/git/commits/{commit_sha}", {
        owner,
        repo: repoName,
        commit_sha: input.baseSha,
      });

      const upserts = input.changes.filter(
        (change): change is Extract<FileChange, { kind: "upsert" }> => change.kind === "upsert",
      );
      const blobShas = await mapLimit(upserts, BLOB_CONCURRENCY, async (change) => {
        const blob = await octokit.request("POST /repos/{owner}/{repo}/git/blobs", {
          owner,
          repo: repoName,
          content: Buffer.from(change.content).toString("base64"),
          encoding: "base64",
        });
        return blob.data.sha;
      });
      const blobByPath = new Map(upserts.map((change, i) => [change.path, blobShas[i] as string]));

      const tree = input.changes.map((change) =>
        change.kind === "delete"
          ? { path: change.path, mode: "100644" as const, type: "blob" as const, sha: null }
          : {
              path: change.path,
              mode: change.mode,
              type: "blob" as const,
              sha: blobByPath.get(change.path) as string,
            },
      );
      const createdTree = await octokit.request("POST /repos/{owner}/{repo}/git/trees", {
        owner,
        repo: repoName,
        base_tree: base.data.tree.sha,
        tree,
      });
      const commit = await octokit.request("POST /repos/{owner}/{repo}/git/commits", {
        owner,
        repo: repoName,
        message: input.message,
        tree: createdTree.data.sha,
        parents: [input.baseSha],
      });

      const ref = `refs/heads/${input.branch}`;
      try {
        await octokit.request("POST /repos/{owner}/{repo}/git/refs", {
          owner,
          repo: repoName,
          ref,
          sha: commit.data.sha,
        });
      } catch (error) {
        if (statusOf(error) !== 422) throw error;
        // The branch belongs to the factory, so a retried publish force-moves it.
        // `{+ref}` keeps the slashes in branch names literal; GitHub 404s on %2F here.
        await octokit.request("PATCH /repos/{owner}/{repo}/git/refs/{+ref}", {
          owner,
          repo: repoName,
          ref: `heads/${input.branch}`,
          sha: commit.data.sha,
          force: true,
        });
      }
      return { commitSha: commit.data.sha };
    });
  }

  async function openPullRequest(slug: string, input: OpenPullRequestInput): Promise<PullRequest> {
    requireWrite("openPullRequest");
    const repo = parseSlug(slug);
    const { owner, name: repoName } = repo;
    const octokit = await client(repo, WRITE_PERMISSIONS);
    const toPullRequest = (pr: {
      number: number;
      html_url: string;
      user?: { login: string } | null;
    }): PullRequest => ({
      number: pr.number,
      url: pr.html_url,
      authorLogin: pr.user?.login ?? null,
    });

    return call("openPullRequest", repo, async () => {
      const existing = await octokit.request("GET /repos/{owner}/{repo}/pulls", {
        owner,
        repo: repoName,
        state: "open",
        head: `${owner}:${input.head}`,
        base: input.base,
        per_page: 1,
      });
      const found = existing.data[0];
      if (found) return toPullRequest(found);

      const created = await octokit.request("POST /repos/{owner}/{repo}/pulls", {
        owner,
        repo: repoName,
        head: input.head,
        base: input.base,
        title: input.title,
        body: input.body,
        draft: input.draft,
      });
      return toPullRequest(created.data);
    });
  }

  async function requestReviewers(
    slug: string,
    prNumber: number,
    logins: string[],
  ): Promise<ReviewerRequestResult> {
    requireWrite("requestReviewers");
    const repo = parseSlug(slug);
    const { owner, name: repoName } = repo;
    const octokit = await client(repo, WRITE_PERMISSIONS);

    return call("requestReviewers", repo, async () => {
      const pr = await octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", {
        owner,
        repo: repoName,
        pull_number: prNumber,
      });
      const author = pr.data.user?.login.toLowerCase();
      const result: ReviewerRequestResult = { requested: [], skipped: [] };
      for (const login of logins) {
        if (login.toLowerCase() === author) {
          result.skipped.push({ login, reason: "is the pull request author" });
          continue;
        }
        try {
          await octokit.request(
            "POST /repos/{owner}/{repo}/pulls/{pull_number}/requested_reviewers",
            {
              owner,
              repo: repoName,
              pull_number: prNumber,
              reviewers: [login],
            },
          );
          result.requested.push(login);
        } catch (error) {
          if (statusOf(error) !== 422) throw error;
          result.skipped.push({ login, reason: messageOf(error).slice(0, 200) });
        }
      }
      return result;
    });
  }

  return {
    id: "github",
    canWrite,

    async getRepo(slug): Promise<RepoInfo> {
      const repo = parseSlug(slug);
      const octokit = await client(repo, READ_PERMISSIONS);
      return call("getRepo", repo, async () => {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}", {
          owner: repo.owner,
          repo: repo.name,
        });
        return {
          defaultBranch: data.default_branch,
          isPrivate: data.private,
          description: data.description ?? "",
        };
      });
    },

    async getBranchHead(slug, branch) {
      const repo = parseSlug(slug);
      const octokit = await client(repo, READ_PERMISSIONS);
      try {
        return await call("getBranchHead", repo, async () => {
          // `{+branch}` keeps slashes in branch names literal, but is not a typed route.
          const response = (await octokit.request("GET /repos/{owner}/{repo}/branches/{+branch}", {
            owner: repo.owner,
            repo: repo.name,
            branch,
          })) as { data: { commit: { sha: string } } };
          return response.data.commit.sha;
        });
      } catch (error) {
        if (error instanceof ScmError && error.status === 404) {
          throw new ScmError(
            `Branch "${branch}" was not found in ${repo.owner}/${repo.name}.`,
            404,
            { cause: error },
          );
        }
        throw error;
      }
    },

    async getCloneAccess(slug): Promise<CloneAccess> {
      const repo = parseSlug(slug);
      const token = await tokenFor(repo, READ_PERMISSIONS);
      return {
        url: `${origin}/${repo.owner}/${repo.name}.git`,
        headers: {
          Authorization: `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
        },
      };
    },

    publishBranch,
    openPullRequest,
    requestReviewers,
  };
}
