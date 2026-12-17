import type { TaskDto } from "@af/core/api-contract";

/** Plain Git catalogs can supply an HTTPS clone URL instead of a project path. */
function webRemote(slug: string | null): URL | null {
  if (!slug || !/^https?:\/\//i.test(slug) || !URL.canParse(slug)) return null;
  const url = new URL(slug);
  url.pathname = url.pathname.replace(/\.git\/?$/, "");
  return url;
}

export function taskRepoUrl(task: Pick<TaskDto, "repoUrl" | "repoSlug">): string | null {
  if (task.repoUrl !== undefined) return task.repoUrl;
  const remote = webRemote(task.repoSlug);
  return remote ? remote.origin + remote.pathname : null;
}

export function taskTarget(task: Pick<TaskDto, "tla" | "repo" | "repoSlug">): string | null {
  const path = webRemote(task.repoSlug)?.pathname.slice(1);
  if (path) return path;
  if (task.repoSlug && !/^(?:[a-z]+:|[^/]+@|[~./])/i.test(task.repoSlug)) return task.repoSlug;
  if (task.tla && task.repo) return `${task.tla}/${task.repo}`;
  return task.repo ?? task.tla;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export function formatMemory(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

export function formatAge(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (Number.isNaN(seconds)) return "?";
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

/** A day as a heading: "Today", "Yesterday", or the date. */
export function formatDay(iso: string, now: number): string {
  const day = new Date(iso);
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round((start(new Date(now)).getTime() - start(day).getTime()) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return day.toLocaleDateString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(day.getFullYear() !== new Date(now).getFullYear() && { year: "numeric" }),
  });
}

/** How long the task has been, or was, worked on. */
export function taskElapsedMs(
  task: Pick<TaskDto, "startedAt" | "finishedAt">,
  now: number,
): number | null {
  if (!task.startedAt) return null;
  const end = task.finishedAt ? new Date(task.finishedAt).getTime() : now;
  return Math.max(0, end - new Date(task.startedAt).getTime());
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isGitLabRequest(url: string) {
  return url.includes("/merge_requests/");
}
