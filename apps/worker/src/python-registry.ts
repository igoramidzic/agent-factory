import { createHash } from "node:crypto";

const project = /^\/simple\/([a-z0-9]+(?:-[a-z0-9]+)*)\/$/;
const files = "https://files.pythonhosted.org/packages/";
const wheel =
  /^[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{60}\/(([A-Za-z0-9][A-Za-z0-9_.]*)-[A-Za-z0-9_.]+(?:-[0-9][A-Za-z0-9_.]*)?(?:-[A-Za-z0-9_.]+){3}\.whl)$/;
const normalize = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");
const invalid = () => new Error("Unavailable Python dependency");

interface Distribution {
  filename?: string;
  url?: string;
  hashes?: { sha256?: string };
  "requires-python"?: string | null;
  yanked?: boolean | string;
}

// Rebuild PEP 691 metadata. No upstream HTML, metadata URLs or source archives
// reach pip. Keep the digest in the local path so downloads are stateless.
function distribution(item: Distribution, name: string, origin: string) {
  if (typeof item?.url !== "string" || !item.url.startsWith(files) || item.url.length > 400) return;
  const suffix = item.url.slice(files.length);
  const match = wheel.exec(suffix);
  const sha256 = item.hashes?.sha256;
  const requires = item["requires-python"];
  if (
    !match ||
    match[1] !== item.filename ||
    normalize(match[2]!) !== name ||
    typeof sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    (requires !== null &&
      requires !== undefined &&
      (typeof requires !== "string" ||
        requires.length > 256 ||
        !requires
          .split(",")
          .every((spec) => /^(?:[<>]=?|[!~=]=)\s*\d[a-zA-Z0-9.+!*-]*$/.test(spec.trim()))))
  )
    return;
  return {
    filename: item.filename,
    url: origin + "/packages/" + sha256 + "/" + suffix,
    hashes: { sha256 },
    "requires-python": requires ?? null,
    yanked: item.yanked !== undefined && item.yanked !== false,
  };
}

export async function pythonRegistry(
  path: string,
  origin: string,
  get: (host: string, path: string) => Promise<Buffer>,
): Promise<{ type: string; bytes: Buffer }> {
  if (origin !== "http://127.0.0.1:4873" || path.length > 480) throw invalid();
  const name = project.exec(path)?.[1];
  if (name && name.length <= 200) {
    const data = await get("pypi.org", path);
    let index: { name?: string; files?: Distribution[] };
    try {
      index = JSON.parse(data.toString("utf8")) as typeof index;
    } catch {
      throw invalid();
    }
    if (
      typeof index?.name !== "string" ||
      normalize(index.name) !== name ||
      !Array.isArray(index.files)
    )
      throw invalid();
    const entries = index.files.map((item) => distribution(item, name, origin)).filter(Boolean);
    return {
      type: "application/vnd.pypi.simple.v1+json",
      bytes: Buffer.from(JSON.stringify({ meta: { "api-version": "1.0" }, name, files: entries })),
    };
  }
  const download = /^\/packages\/([a-f0-9]{64})\/(.+)$/.exec(path);
  if (!download || !wheel.test(download[2]!)) throw invalid();
  const bytes = await get("files.pythonhosted.org", "/packages/" + download[2]);
  if (
    bytes.length < 4 ||
    bytes.readUInt32LE(0) !== 0x04034b50 ||
    createHash("sha256").update(bytes).digest("hex") !== download[1]
  )
    throw invalid();
  return { type: "application/octet-stream", bytes };
}
