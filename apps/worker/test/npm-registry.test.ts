import { expect, it, vi } from "vitest";
import { npmRegistry } from "../src/npm-registry";

const host = "registry.npmjs.org";
const origin = "http://127.0.0.1:4873";
const version = "2.3.4-beta.1";
const name = "@team/ui-kit";
const path = "/@team/ui-kit/-/ui-kit-" + version + ".tgz";
const manifest = {
  name,
  version,
  dependencies: { lib: "^1.0.0" },
  dist: { tarball: "https://" + host + path, integrity: "sha512-example", shasum: "abc" },
};
const metadata = {
  name,
  "dist-tags": { latest: version },
  time: { [version]: "2024-01-01T00:00:00Z" },
  versions: { [version]: manifest },
};
const encoded = (value: unknown) => Buffer.from(JSON.stringify(value));
const local = { ...manifest, dist: { ...manifest.dist, tarball: origin + path } };

it.each(["/@team%2fui-kit", "/@team%2Fui-kit", "/@team/ui-kit", "/%40team%2Fui-kit"])(
  "serves scoped package metadata for %s without losing publication dates or integrity",
  async (request) => {
    const get = vi.fn(async () =>
      encoded({
        ...metadata,
        readme: manifest.dist.tarball,
        versions: {
          [version]: { ...manifest, devDependencies: { unneeded: "1" }, readme: "unused" },
          "1.0.0": {
            name,
            version: "1.0.0",
            dist: { tarball: "https://other.invalid/package.tgz" },
          },
        },
      }),
    );
    const result = await npmRegistry(request, origin, get);
    expect(get.mock.calls).toEqual([[host, "/@team%2fui-kit"]]);
    expect(result.type).toBe("application/json");
    expect(JSON.parse(result.bytes.toString())).toEqual({
      ...metadata,
      versions: { [version]: local },
    });
  },
);

it("handles public unscoped manifests and rewrites only the matching dist.tarball", async () => {
  const url = "https://registry.npmjs.org/a.b_c/-/a.b_c-1.0.0.tgz";
  const pkg = { name: "a.b_c", version: "1.0.0", homepage: url, dist: { tarball: url } };
  const get = vi.fn(async () => encoded(pkg));
  const result = await npmRegistry("/a.b_c/latest", origin, get);
  expect(get).toHaveBeenCalledWith(host, "/a.b_c/latest");
  expect(JSON.parse(result.bytes.toString())).toEqual({
    ...pkg,
    dist: { tarball: origin + "/a.b_c/-/a.b_c-1.0.0.tgz" },
  });
  const scoped = await npmRegistry("/@team/ui-kit/" + version, origin, async () =>
    encoded(manifest),
  );
  expect(JSON.parse(scoped.bytes.toString())).toEqual(local);
});

it.each([
  [path, path],
  ["/@team%2fui-kit/-/ui-kit-2.3.4-beta.1.tgz", path],
  ["/foo/-/foo-0.0.1.tgz", "/foo/-/foo-0.0.1.tgz"],
  ["/foo/-/foo-1.2.3-rc.1+build.5.tgz", "/foo/-/foo-1.2.3-rc.1+build.5.tgz"],
])("serves the original tarball bytes for %s", async (request, target) => {
  const bytes = Buffer.from([31, 139, 8, 0, 255]);
  const get = vi.fn(async () => bytes);
  expect(await npmRegistry(request, origin, get)).toEqual({
    type: "application/octet-stream",
    bytes,
  });
  expect(get.mock.calls).toEqual([[host, target]]);
});

it("serves only versioned npm attestations for release policy checks", async () => {
  const get = vi.fn(async () => Buffer.from("{}"));
  const target = "/-/npm/v1/attestations/@team/ui-kit@2.0.0";
  expect((await npmRegistry(target, origin, get)).type).toBe("application/json");
  await expect(npmRegistry(target + "?extra=value", origin, get)).rejects.toThrow();
  expect(get.mock.calls).toEqual([[host, target]]);
});
it("rejects non-package paths, ambiguous encodings and unexpected origins before any request", async () => {
  const get = vi.fn();
  for (const request of [
    "",
    "/",
    "/-/whoami",
    "/-/npm/v1/security/advisories/bulk",
    "/_all_docs",
    "https://registry.npmjs.org/foo",
    "//other.invalid/foo",
    "/foo?token=secret",
    "/foo#fragment",
    "/foo\\x",
    "/foo\r\nX-Secret: value",
    "/foo/../bar",
    "/%2e%2e/bar",
    "/foo%2fbar",
    "/@a%252Fb",
    "/@a%2F..",
    "/.hidden",
    "/favicon.ico",
    "/node_modules",
    "/@a/b/c",
    "/a/",
    "/foo/-/bar-1.0.0.tgz",
    "/foo/-/foo-1.tgz",
    "/foo/-/foo-1.0.0..tgz",
    "/foo/-/foo-1.0.0.tgz?x=y",
    "/foo/-/foo-1.0.0-beta..1.tgz",
    "/a/./b",
    "/a/extra",
    "/foo//1.0.0",
    "/" + "a".repeat(215),
  ])
    await expect(npmRegistry(request, origin, get), request).rejects.toThrow(
      "Unavailable npm package",
    );
  await expect(npmRegistry("/foo", "https://other.invalid", get)).rejects.toThrow(
    "Unavailable npm package",
  );
  expect(get).not.toHaveBeenCalled();
});

it("rejects invalid JSON, mismatched versions and noncanonical tarball URLs without forwarding diagnostics", async () => {
  for (const bytes of [
    Buffer.from("sensitive malformed registry response"),
    encoded(null),
    encoded({ name }),
    encoded({ ...metadata, name: "other" }),
    encoded({ ...metadata, versions: {} }),
    encoded({ ...metadata, versions: { "1.0.0": manifest } }),
    ...[
      "https://registry.npmjs.org.evil.invalid" + path,
      "https://registry.npmjs.org@other.invalid" + path,
      "http://registry.npmjs.org" + path,
      "https://registry.npmjs.org:443" + path,
      manifest.dist.tarball + "?token=secret",
      "https://registry.npmjs.org/@other/ui-kit/-/ui-kit-2.3.4-beta.1.tgz",
      "https://registry.npmjs.org/../" + path,
    ].map((tarball) =>
      encoded({ ...metadata, versions: { [version]: { ...manifest, dist: { tarball } } } }),
    ),
  ]) {
    const get = vi.fn(async () => bytes);
    await expect(npmRegistry("/@team/ui-kit", origin, get)).rejects.toEqual(
      Error("Unavailable npm package"),
    );
    expect(get).toHaveBeenCalledTimes(1);
  }
  await expect(
    npmRegistry("/@team/ui-kit/1.0.0", origin, async () => encoded(manifest)),
  ).rejects.toThrow("Unavailable npm package");
});
