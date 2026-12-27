import {
  readLimits,
  RepositoryError,
  type ProviderRequest,
  type RepositoryMetrics,
  type RepositoryTree,
} from "./ports/repository";

/**
 * A bounded cache of what commits hold. No cached credentials, promises, failed reads, branch
 * heads or authorization decisions.
 */
export function snapshotCache() {
  const cache = new Map<string, { value: RepositoryTree | Uint8Array; bytes: number }>();
  let bytes = 0;
  return async function cached<T extends RepositoryTree | Uint8Array>(
    metrics: RepositoryMetrics,
    key: string,
    load: () => Promise<T>,
  ) {
    const hit = cache.get(key);
    if (hit) {
      metrics.cacheHits++;
      cache.delete(key);
      cache.set(key, hit);
      return hit.value as T;
    }
    metrics.cacheMisses++;
    const value = await load();
    const size = value instanceof Uint8Array ? value.byteLength : JSON.stringify(value).length * 2;
    if (!cache.has(key)) {
      cache.set(key, { value, bytes: size });
      bytes += size;
      while (cache.size > 128 || bytes > 16 * 1024 * 1024) {
        const first = cache.keys().next().value!;
        bytes -= cache.get(first)!.bytes;
        cache.delete(first);
      }
    }
    return value;
  };
}

/** Bound provider reads for both saved and on-demand snapshots. */
export function repositoryRequests(signal: AbortSignal) {
  const metrics: RepositoryMetrics = {
    authorizationMs: 0,
    providerMs: [],
    cacheHits: 0,
    cacheMisses: 0,
    files: 0,
    bytes: 0,
    resultBytes: 0,
    toolCalls: 0,
    limited: false,
  };
  let active = 0;
  let reserved = 0;
  const waiting: (() => void)[] = [];
  const request: ProviderRequest = async (read) => {
    signal.throwIfAborted();
    if (++reserved > readLimits.requests) {
      metrics.limited = true;
      throw new RepositoryError("limit");
    }
    if (active >= 4) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    const index = signal.aborted ? -1 : metrics.providerMs.push(0) - 1;
    const start = Date.now();
    try {
      signal.throwIfAborted();
      const value = await read();
      signal.throwIfAborted();
      return value;
    } finally {
      if (index >= 0) metrics.providerMs[index] = Math.max(0, Date.now() - start);
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
  return { metrics, request };
}
