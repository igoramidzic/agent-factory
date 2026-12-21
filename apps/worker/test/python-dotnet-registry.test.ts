import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { PACKAGE_ORIGIN as origin } from "@af/core";
import { pythonRegistry } from "../src/python-registry";
import { dotnetRegistry } from "../src/dotnet-registry";

const archive = Buffer.from("PK\x03\x04fixture");
const sha256 = createHash("sha256").update(archive).digest("hex");
const filename = "example_pkg-1.2.0-py3-none-any.whl";
const suffix = "0d/42/" + "a".repeat(60) + "/" + filename;
const url = "https://files.pythonhosted.org/packages/" + suffix;
const download = "/packages/" + sha256 + "/" + suffix;
const simple = "/simple/example-pkg/";
const blob = (data: unknown) => Buffer.from(JSON.stringify(data));
const get = () => vi.fn<(host: string, path: string) => Promise<Buffer>>();

it("rebuilds PyPI's simple index with verified wheel links, compatibility and yank status", async () => {
  const wheel = {
    filename,
    url,
    hashes: { sha256 },
    "requires-python": ">=3.10,<4",
    yanked: "private reason",
    "core-metadata": true,
  };
  const fetch = get()
    .mockResolvedValueOnce(
      blob({
        name: "Example.Pkg",
        files: [
          wheel,
          { ...wheel, filename: "other.whl" },
          {
            ...wheel,
            url: url.replace("example_pkg", "other"),
            filename: filename.replace("example_pkg", "other"),
          },
          { ...wheel, hashes: { sha256: "invalid" } },
          { ...wheel, "requires-python": "<script>" },
          {
            ...wheel,
            url: url.replace("files.pythonhosted.org", "files.pythonhosted.org@elsewhere"),
          },
          { ...wheel, url: url.replace("/packages/", "/../packages/") },
          { ...wheel, url: url + "?query" },
          { ...wheel, url: url + ".metadata" },
          { ...wheel, url: url.replace(".whl", ".tar.gz") },
          { ...wheel, url: 42 },
        ],
      }),
    )
    .mockResolvedValueOnce(archive);
  const result = await pythonRegistry(simple, origin, fetch);
  expect(fetch).toHaveBeenCalledWith("pypi.org", simple);
  expect(result.type).toBe("application/vnd.pypi.simple.v1+json");
  expect(JSON.parse(result.bytes.toString())).toEqual({
    meta: { "api-version": "1.0" },
    name: "example-pkg",
    files: [
      {
        filename,
        url: origin + download,
        hashes: { sha256 },
        "requires-python": ">=3.10,<4",
        yanked: true,
      },
    ],
  });
  expect((await pythonRegistry(download, origin, fetch)).bytes).toEqual(archive);
  expect(fetch).toHaveBeenLastCalledWith("files.pythonhosted.org", "/packages/" + suffix);
});

it("rejects invalid index data, unexpected wheel content and mismatched digests", async () => {
  const fetch = get();
  for (const data of [
    Buffer.from("<html>"),
    blob({ name: "other", files: [] }),
    blob({ name: "example-pkg" }),
  ]) {
    fetch.mockResolvedValueOnce(data);
    await expect(pythonRegistry(simple, origin, fetch)).rejects.toThrow("Unavailable Python");
  }
  for (const data of [Buffer.from(""), Buffer.from("<html>"), Buffer.concat([archive, archive])]) {
    fetch.mockResolvedValueOnce(data);
    await expect(pythonRegistry(download, origin, fetch)).rejects.toThrow("Unavailable Python");
  }
});

it("refuses noncanonical, encoded or off-host PyPI requests before network access", async () => {
  const fetch = get();
  for (const path of [
    "/",
    "//other/simple/pkg/",
    "/simple/foo--bar/",
    "/simple/%2e%2e/",
    "/simple/foo",
    "/simple/other_pkg/",
    simple + "#x",
    simple + "?",
    download + ".metadata",
    download + "?query",
    download.replace("/0d/", "/../"),
    download.replace("42/", "%2f/"),
    download.replace(".whl", ".tar.gz"),
    "/packages/" + suffix,
    url,
  ])
    await expect(pythonRegistry(path, origin, fetch)).rejects.toThrow("Unavailable Python");
  await expect(pythonRegistry(simple, "http://example.test", fetch)).rejects.toThrow(
    "Unavailable Python",
  );
  expect(fetch).not.toHaveBeenCalled();
});

const root = "/v3-flatcontainer/";
const index = root + "test.sdk/index.json";
const nupkg = root + "test.sdk/2.1.0-rc.3/test.sdk.2.1.0-rc.3.nupkg";

it("serves a local NuGet service index, sanitized versions and exact package downloads", async () => {
  const fetch = get()
    .mockResolvedValueOnce(
      blob({
        versions: ["1.0.0", "1.0.0.1", "2.1.0-rc.3", "1.0.0+sha", "../", 3],
        extra: "https://elsewhere",
      }),
    )
    .mockResolvedValueOnce(archive);
  const service = await dotnetRegistry("/v3/index.json", origin, fetch);
  expect(fetch).not.toHaveBeenCalled();
  expect(service.type).toBe("application/json");
  expect(JSON.parse(service.bytes.toString())).toEqual({
    version: "3.0.0",
    resources: [{ "@id": origin + root, "@type": "PackageBaseAddress/3.0.0" }],
  });
  expect(JSON.parse((await dotnetRegistry(index, origin, fetch)).bytes.toString())).toEqual({
    versions: ["1.0.0", "1.0.0.1", "2.1.0-rc.3"],
  });
  expect((await dotnetRegistry(nupkg, origin, fetch)).bytes).toEqual(archive);
  expect(fetch.mock.calls).toEqual([
    ["api.nuget.org", index],
    ["api.nuget.org", nupkg],
  ]);
});

it("limits NuGet to lowercase flat container lookups and matching package filenames", async () => {
  const fetch = get();
  for (const path of [
    "/v3/index.json?query",
    "/v3/other",
    "https://api.nuget.org" + index,
    index.replace("test", "TEST"),
    root + "../index.json",
    root + "%2e/index.json",
    index + "?query",
    nupkg + "#x",
    nupkg + ".sha512",
    nupkg.replace("/test.sdk/", "/foo/"),
    nupkg.replace("rc.3/", "rc.4/"),
    nupkg.replace("2.1.0-rc.3/", "%2F/"),
  ])
    await expect(dotnetRegistry(path, origin, fetch)).rejects.toThrow("Unavailable NuGet");
  await expect(dotnetRegistry(index, "https://elsewhere", fetch)).rejects.toThrow(
    "Unavailable NuGet",
  );
  expect(fetch).not.toHaveBeenCalled();
  for (const reply of [Buffer.from("invalid"), blob({ versions: "not an array" })]) {
    fetch.mockResolvedValueOnce(reply);
    await expect(dotnetRegistry(index, origin, fetch)).rejects.toThrow("Unavailable NuGet");
  }
  fetch.mockResolvedValueOnce(Buffer.from("<html>"));
  await expect(dotnetRegistry(nupkg, origin, fetch)).rejects.toThrow("Unavailable NuGet");
});
