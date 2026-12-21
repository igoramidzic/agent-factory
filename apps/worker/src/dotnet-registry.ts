const invalid = () => new Error("Unavailable NuGet dependency");
const json = (value: unknown) => ({
  type: "application/json",
  bytes: Buffer.from(JSON.stringify(value)),
});
const version = (s: unknown): s is string =>
  typeof s === "string" &&
  s.length <= 64 &&
  /^\d+(?:\.\d+){2,3}(?:-[a-z0-9-]+(?:\.[a-z0-9-]+)*)?$/.test(s);

// Only advertise the NuGet v3 flat container. All resource URLs are local.
export async function dotnetRegistry(
  path: string,
  origin: string,
  get: (host: string, path: string) => Promise<Buffer>,
): Promise<{ type: string; bytes: Buffer }> {
  if (origin !== "http://127.0.0.1:4873" || path.length > 400) throw invalid();
  if (path === "/v3/index.json")
    return json({
      version: "3.0.0",
      resources: [{ "@id": origin + "/v3-flatcontainer/", "@type": "PackageBaseAddress/3.0.0" }],
    });
  const parts = path.split("/");
  const [, prefix, id, release, filename] = parts;
  if (
    parts[0] !== "" ||
    prefix !== "v3-flatcontainer" ||
    !id ||
    id.length > 100 ||
    !/^[a-z0-9_]+(?:[.-][a-z0-9_]+)*$/.test(id)
  )
    throw invalid();
  if (parts.length === 4 && release === "index.json") {
    const data = await get("api.nuget.org", path);
    let index: { versions?: unknown[] };
    try {
      index = JSON.parse(data.toString("utf8")) as typeof index;
    } catch {
      throw invalid();
    }
    if (!Array.isArray(index?.versions)) throw invalid();
    return json({ versions: index.versions.filter(version) });
  }
  if (parts.length !== 5 || !version(release) || filename !== id + "." + release + ".nupkg")
    throw invalid();
  const bytes = await get("api.nuget.org", path);
  if (bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50) throw invalid();
  return { type: "application/octet-stream", bytes };
}
