import { parseDocument } from "yaml";
import type { Sandbox, TestService } from "../ports/sandbox";

const services = ["postgres", "redis"] as const;
const compose = /^(?:docker-)?compose(?:[.-](?:test|ci|integration|dev|override))?\.ya?ml$/;
const actions = /^\.github\/workflows\/[\w.-]+\.ya?ml$/;
const gitlab = /^\.gitlab-ci\.ya?ml$/;
const image =
  /^(?:docker\.io\/)?(?:library\/)?(postgres|redis)(?::\w[\w.-]{0,127})?(?:@sha256:[0-9a-f]{64})?$/;
const manifest =
  /^(?:package\.json|requirements(?:-(?:dev|test))?\.txt|pyproject\.toml|[\w.-]+\.(?:[cf]sproj|vbproj))$/i;
const settings =
  /^(?:\.env(?:\.test)?\.(?:example|sample)|appsettings\.test(?:ing)?\.json|pytest\.ini|conftest\.py|(?:vitest|jest|playwright)\.(?:config|setup)\.[cm]?[jt]s)$/i;
const tests =
  /^(?:[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?|test\.[cm]?[jt]s|test_[\w.-]+\.py|[\w.-]+_test\.py|[\w.-]*Tests?\.cs)$/i;

function priority(path: string) {
  if (compose.test(path) || actions.test(path) || gitlab.test(path)) return 0;
  if (
    !/^(?:[\w-][\w.-]*\/){0,5}[\w.-]+$/.test(path) ||
    /(?:^|\/)(?:docs?|examples?|samples?|fixtures?|__fixtures__|vendor|node_modules|dist|build|generated)\//i.test(
      path,
    )
  )
    return;
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (manifest.test(name)) return 1;
  if (settings.test(name)) return 2;
  if (tests.test(name)) return 3;
  return;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

// A service declaration is sufficient. A driver alone may only be used by
// production code, so require a corresponding test or configuration signal.
class Evidence {
  declared = new Set<TestService>();
  drivers = new Set<TestService>();
  signals = new Set<TestService>();

  result() {
    return services.filter(
      (s) => this.declared.has(s) || (this.drivers.has(s) && this.signals.has(s)),
    );
  }

  private service(value: unknown) {
    const match = typeof value === "string" && image.exec(value);
    if (match) this.declared.add(match[1] as TestService);
  }

  private signal(text: string) {
    const pg =
      /\b(?:TEST_)?(?:POSTGRES(?:QL)?_(?:URL|HOST|DB|PORT|USER)|PGHOST|PGPORT|PGDATABASE)\b/i;
    const database =
      /\b(?:TEST_)?DATABASE_URL\b(?![ \t]*=[ \t]*["']?(?:mysql|mariadb|sqlite|sqlserver):)/i;
    const postgres =
      /\b(?:postgres(?:ql)?:\/\/|django\.db\.backends\.postgresql\b|ConnectionStrings__(?:Postgres(?:ql)?|DefaultConnection)\b|Host=[^;\r\n]{1,256};[^\r\n]{0,256}\bDatabase=)/i;
    const redis =
      /\b(?:rediss?:\/\/|(?:TEST_)?REDIS_(?:URL|HOST|PORT|CONNECTION_STRING)\b|ConnectionStrings__Redis\b|(?:localhost|127\.0\.0\.1):6379\b)/i;
    if (pg.test(text) || database.test(text) || postgres.test(text)) this.signals.add("postgres");
    if (redis.test(text)) this.signals.add("redis");
  }

  private variables(value: unknown) {
    for (const [name, setting] of Object.entries(record(value))) {
      if (typeof setting === "string" && /^(?:mysql|mariadb|sqlite|sqlserver):/i.test(setting))
        continue;
      this.signal(name);
    }
  }

  private yaml(path: string, text: string) {
    const doc = parseDocument(text, { logLevel: "silent", resolveKnownTags: false });
    if (doc.errors.length) return;
    const root = record(doc.toJS({ maxAliasCount: 0 }));
    if (gitlab.test(path)) {
      for (const node of [root, ...Object.values(root).map(record)]) {
        this.variables(node.variables);
        if (Array.isArray(node.services))
          for (const service of node.services)
            this.service(typeof service === "string" ? service : record(service).name);
      }
    } else {
      const workflow = actions.test(path);
      if (workflow) this.variables(root.env);
      for (const node of workflow ? Object.values(record(root.jobs)).map(record) : [root]) {
        for (const entry of Object.values(record(node.services))) {
          const service = record(entry);
          if (!("build" in service)) this.service(service.image);
        }
        if (workflow) {
          this.variables(node.env);
          if (Array.isArray(node.steps))
            for (const step of node.steps) this.variables(record(step).env);
        }
      }
    }
  }

  private python(line: string) {
    const name = /^\s*([\w.-]+)(?=\s|$|\[|[=~!<>])/.exec(line)?.[1]?.toLowerCase();
    if (name && /^(?:psycopg(?:2|-binary|2-binary)?|asyncpg|pg8000)$/.test(name))
      this.drivers.add("postgres");
    if (name && /^(?:redis|aioredis|django-redis)$/.test(name)) this.drivers.add("redis");
  }

  inspect(path: string, text: string) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (path.endsWith(".yaml") || path.endsWith(".yml")) this.yaml(path, text);
    else if (name === "package.json") {
      const pkg = record(JSON.parse(text));
      for (const deps of [pkg.dependencies, pkg.devDependencies]) {
        for (const [key, version] of Object.entries(record(deps))) {
          if (typeof version !== "string") continue;
          if (/^(?:pg|postgres|pg-promise|@prisma\/adapter-pg)$/.test(key))
            this.drivers.add("postgres");
          if (/^(?:redis|ioredis|@redis\/client)$/.test(key)) this.drivers.add("redis");
        }
      }
      for (const [key, script] of Object.entries(record(pkg.scripts)))
        if (/^(?:pre)?test(?:$|:)/.test(key) && typeof script === "string") this.signal(script);
    } else if (name === "pyproject.toml") {
      const project = text.split(/^[ \t]*\[project\][ \t]*$/m)[1]?.split(/^[ \t]*\[/m)[0] ?? "";
      const list = /^[ \t]*dependencies\s*=\s*\[([\s\S]*?)\]\s*$/m.exec(
        project.replace(/#.*$/gm, ""),
      );
      if (list) for (const item of list[1]!.matchAll(/["']([^"'\n]+)["']/g)) this.python(item[1]!);
    } else if (name.endsWith(".txt")) {
      for (const line of text.split("\n")) this.python(line);
    } else if (/\.(?:[cf]sproj|vbproj)$/i.test(name)) {
      const source = text.replace(/<!--[\s\S]*?-->/g, "");
      for (const entry of source.matchAll(/<PackageReference\s+([^<>]{1,1024})>/gi)) {
        const id = /\bInclude\s*=\s*["']([\w.-]+)["']/i.exec(entry[1]!)?.[1];
        if (id && /^Npgsql(?:\.EntityFrameworkCore\.PostgreSQL)?$/i.test(id))
          this.drivers.add("postgres");
        if (
          id &&
          /^(?:StackExchange\.Redis|Microsoft\.Extensions\.Caching\.StackExchangeRedis)$/i.test(id)
        )
          this.drivers.add("redis");
      }
    } else this.signal(text.replace(/^[ \t]*(?:#|\/\/).*$/gm, ""));
  }
}

/** Inspect only pinned regular files. Object names travel over stdin, never
 * through shell interpolation. Keep both the number of execs and total bytes
 * bounded even on repositories with many packages and tests. */
export async function detectTestServices(
  box: Sandbox,
  signal: AbortSignal,
): Promise<TestService[]> {
  signal.throwIfAborted();
  const options = { signal, timeoutMs: 10000 };
  const tree = await box.exec(
    "set -o pipefail; git --no-replace-objects ls-tree -rlz HEAD | head -c 2097153",
    options,
  );
  signal.throwIfAborted();
  if (
    tree.exitCode !== 0 ||
    tree.timedOut ||
    Buffer.byteLength(tree.stdout) > 2097152 ||
    !tree.stdout.endsWith("\0")
  )
    return [];
  const candidates = [];
  for (const row of tree.stdout.split("\0")) {
    const entry =
      /^100(?:644|755) blob ([a-f0-9]{40}(?:[a-f0-9]{24})?) +(\d+)\t([^\r\n\t]{1,256})$/.exec(row);
    if (!entry) continue;
    const path = entry[3]!;
    const rank = priority(path);
    const size = Number(entry[2]);
    if (rank !== undefined && size > 0 && size <= 32768)
      candidates.push({ path, id: entry[1]!, size, rank });
  }
  const files = candidates.sort((a, b) => a.rank - b.rank).slice(0, 32);
  if (!files.length) return [];
  const read = await box.exec("git --no-replace-objects cat-file --batch", {
    ...options,
    stdin: files.map((f) => f.id + "\n").join(""),
  });
  signal.throwIfAborted();
  if (read.exitCode !== 0 || read.timedOut) return [];
  const bytes = Buffer.from(read.stdout);
  const evidence = new Evidence();
  let offset = 0;
  for (const { path, id, size } of files) {
    const header = id + " blob " + size + "\n";
    if (bytes.toString("utf8", offset, offset + header.length) !== header) return [];
    offset += header.length;
    const text = bytes.toString("utf8", offset, offset + size);
    offset += size;
    if (bytes[offset++] !== 10) return [];
    if (text.includes("\0") || text.includes("\ufffd")) continue;
    try {
      evidence.inspect(path, text);
    } catch {
      // Malformed or unsupported metadata supplies no evidence.
    }
  }
  return offset === bytes.length ? evidence.result() : [];
}
