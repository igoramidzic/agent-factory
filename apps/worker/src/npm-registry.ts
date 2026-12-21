const registry = "registry.npmjs.org";
const unavailable = () => Error("Unavailable npm package");

// Accept npm's @scope%2fname and pnpm's @scope/name. Decode only the
// separator and @ in their defined positions. Never forward a relative URL.
const packagePath =
  /^\/(?:(?:@|%40)([a-z0-9][a-z0-9._-]*)(?:\/|%2f))?([a-z0-9][a-z0-9._-]*)(?:\/(.*))?$/i;
const version =
  /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}(?:-[a-z0-9-]+(?:\.[a-z0-9-]+)*)?(?:\+[a-z0-9-]+(?:\.[a-z0-9-]+)*)?$/i;

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export async function npmRegistry(
  path: string,
  origin: string,
  get: (host: string, path: string) => Promise<Buffer>,
): Promise<{ type: string; bytes: Buffer }> {
  const attest = /^\/-\/npm\/v1\/attestations\/((?:@[\w.-]+\/)?[a-z0-9][\w.-]*)@([^/]+)$/i.exec(
    path,
  );
  if (
    attest &&
    origin === "http://127.0.0.1:4873" &&
    attest[1]!.length <= 214 &&
    version.test(attest[2]!)
  )
    return { type: "application/json", bytes: await get(registry, path) };
  const match = path.length <= 768 && packagePath.exec(path);
  if (!match || origin !== "http://127.0.0.1:4873") throw unavailable();
  const [, scope, base, suffix] = match;
  const name = scope ? "@" + scope + "/" + base : base!;
  if (name.length > 214 || /^(?:node_modules|favicon\.ico)$/i.test(name)) throw unavailable();

  const prefix = "-/" + base + "-";
  const tarball = (v: string) => "/" + name + "/" + prefix + v + ".tgz";
  if (suffix?.startsWith(prefix) && suffix.endsWith(".tgz")) {
    const v = suffix.slice(prefix.length, -4);
    if (!version.test(v)) throw unavailable();
    return { type: "application/octet-stream", bytes: await get(registry, tarball(v)) };
  }

  if (suffix !== undefined && suffix !== "latest" && !version.test(suffix)) throw unavailable();
  const metadataPath = "/" + name.replace("/", "%2f") + (suffix ? "/" + suffix : "");
  const bytes = await get(registry, metadataPath);
  // The registry returns full metadata, including publication dates required
  // for pnpm's minimum release age. Exclude bulky fields unused by installers.
  function manifest(value: unknown, expected?: string) {
    if (!object(value) || value.name !== name || !object(value.dist)) return;
    const v = value.version;
    if (typeof v !== "string" || (expected && v !== expected) || !version.test(v)) return;
    const target = tarball(v);
    if (value.dist.tarball !== "https://" + registry + target) return;
    value.dist.tarball = origin + target;
    delete value.readme;
    delete value.contributors;
    delete value.devDependencies;
    return value;
  }
  try {
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!object(data) || data.name !== name) throw unavailable();
    if (suffix) {
      if (!manifest(data, suffix === "latest" ? undefined : suffix)) throw unavailable();
    } else {
      if (!object(data.versions)) throw unavailable();
      // Historical releases with nonstandard tarballs must never become
      // alternate upstreams or prevent installing a valid release.
      for (const [v, entry] of Object.entries(data.versions)) {
        if (!manifest(entry, v)) delete data.versions[v];
      }
      if (!Object.keys(data.versions).length) throw unavailable();
      delete data.readme;
      delete data.contributors;
    }
    return { type: "application/json", bytes: Buffer.from(JSON.stringify(data)) };
  } catch {
    // JSON parse errors may include untrusted excerpts.
    throw unavailable();
  }
}
