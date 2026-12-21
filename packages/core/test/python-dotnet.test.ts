import { expect, it, vi } from "vitest";
import { PACKAGE_ORIGIN, type Sandbox } from "../src/ports/sandbox";
import { extraDownloads } from "../src/pipeline/python-dotnet";
import { planVerification } from "../src/pipeline/verify";
import type { Repo } from "../src/domain";

type File = { path: string; text: string; mode?: string; size?: number; fail?: boolean };
function fixture(files: File[]) {
  const id = (i: number) => i.toString(16).padStart(40, "0");
  const listing = files
    .map(
      ({ path, text, mode = "100644", size = text.length }, i) =>
        mode + " blob " + id(i) + "   " + size + "\t" + path + "\0",
    )
    .join("");
  const result = (stdout = "", exitCode = 0) => ({ stdout, exitCode, stderr: "", timedOut: false });
  const exec = vi.fn(async (command: string) => {
    if (command.includes("git --no-replace-objects ls-tree -rlz HEAD")) return result(listing);
    const read = /^git --no-replace-objects cat-file blob ([\da-f]{40})/.exec(command);
    if (read) {
      const entry = files[Number.parseInt(read[1]!, 16)]!;
      return result(entry.text, entry.fail ? 1 : 0);
    }
    throw Error("Unexpected command");
  });
  const readFile = vi.fn();
  const box: Sandbox = {
    id: "fixture",
    workdir: "/workspace",
    exec,
    readFile,
    writeFile: vi.fn(),
    destroy: vi.fn(),
  };
  return { box, exec, readFile };
}

// Exercise the actual detection strings, which are the only eligible setup steps.
async function commands() {
  const files = new Map([
    ["requirements.txt", ""],
    ["requirements-dev.txt", ""],
    ["pyproject.toml", "[project]"],
  ]);
  const { box } = fixture([]);
  box.exec = async (command) => {
    const project = command.startsWith("ls *.sln");
    const found = [...files.keys()].some((name) => command.includes("'" + name + "'"));
    return {
      stdout: project ? "Example.csproj" : "",
      exitCode: found ? 0 : 1,
      stderr: "",
      timedOut: false,
    };
  };
  box.readFile = async (name) => Buffer.from(files.get(name)!);
  return (await planVerification(box, {} as Repo, "private")).setup;
}

function generated(command: string) {
  return [...command.matchAll(/printf %s '([a-zA-Z0-9+/=]+)' \| base64 -d > ([^\n]+)/g)].map(
    (m) => [m[2], Buffer.from(m[1]!, "base64").toString()],
  );
}

it("turns only named dependencies from pinned regular inputs into a wheel download", async () => {
  const { box, exec, readFile } = fixture([
    {
      path: "requirements.txt",
      text: [
        "requests[socks]>=2.0,<3 # comment",
        "name == 3.4.1",
        "-e .",
        "nested @ https://example.test/pkg",
        "../local",
        "os; platform_system == 'Linux'",
        "pkg==1; touch me",
        "bad$(cmd)",
        "f".repeat(270),
        "# comment",
      ].join("\n"),
    },
    { path: "requirements-dev.txt", text: "pytest~=8.0\nname == 3.4.1", mode: "100755" },
    {
      path: "pyproject.toml",
      text: JSON.stringify(["urllib3", "not @ git+https://example.test/foo"]),
    },
    { path: "nested/requirements.txt", text: "extra" },
  ]);
  const steps = await extraDownloads(box, await commands(), PACKAGE_ORIGIN);
  expect(steps).toHaveLength(1);
  const step = steps[0]!;
  expect(step.family).toBe("python");
  expect(step.env).toEqual({ PIP_NO_INDEX: "1", PIP_FIND_LINKS: "/opt/wheels /tmp/af-wheels" });
  expect(step.command).toContain("python -I -m pip --isolated download --only-binary=:all:");
  expect(step.command).toContain("--index-url " + PACKAGE_ORIGIN + "/simple");
  expect(step.command).toContain('cd "$dir"');
  expect(step.command).not.toContain("requests");
  expect(generated(step.command)).toEqual([
    ["requirements.txt", "requests[socks]>=2.0,<3\nname == 3.4.1\npytest~=8.0\nurllib3\n"],
  ]);
  expect(exec).toHaveBeenCalledTimes(4);
  expect(exec.mock.calls.at(-1)![0]).toContain("cd /tmp && python -I -S -c");
  expect(readFile).not.toHaveBeenCalled();
});

const xml =
  '<Project Sdk="Custom"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup><ItemGroup>' +
  '<PackageReference Include="Test.Sdk" Version="1.2.0-rc.1" />' +
  '<PackageReference Version="2.0" Include="Example" PrivateAssets="all"/>' +
  '<PackageReference Include="Conditional" Condition="false" Version="3.0"/>' +
  '<PackageReference Include="NoVersion" Version="$(V)" />' +
  '<!--<PackageReference Include="Comment" Version="4.0"/>-->' +
  '<PackageReference Include="https://example.test" Version="1.0" />' +
  '</ItemGroup><Target Name="Danger"><Exec Command="malicious"/></Target></Project>';

it("restores generated NuGet projects in scratch with only literal references and one local feed", async () => {
  const { box, exec } = fixture([
    { path: "$(touch forged)/Untrusted.csproj", text: xml },
    { path: "Sub/other.fsproj", text: xml.replace("net10.0", "net9.0;net10.0") },
    { path: "Ignored.csproj", text: xml.replace("net10.0", "$(Framework)") },
    { path: "Empty.csproj", text: "<Project />" },
    {
      path: "Directory.Build.props",
      text: "<Project><PropertyGroup><Nullable>enable</Nullable></PropertyGroup></Project>",
    },
    { path: "src/Directory.Build.targets", text: "<Project />" },
  ]);
  const steps = await extraDownloads(box, await commands(), PACKAGE_ORIGIN);
  expect(steps).toHaveLength(1);
  const step = steps[0]!;
  expect(step.family).toBe("dotnet");
  const outputs = generated(step.command);
  expect(outputs).toHaveLength(3);
  expect(outputs[0]?.[1]).toContain(
    'value="' + PACKAGE_ORIGIN + '/v3/index.json" allowInsecureConnections="true"',
  );
  expect(outputs[1]?.[1]).toContain('<Project Sdk="Microsoft.NET.Sdk">');
  expect(outputs[1]?.[1]).toContain('<PackageReference Include="Test.Sdk" Version="1.2.0-rc.1" />');
  expect(outputs[1]?.[1]).toContain('<PackageReference Include="Example" Version="2.0" />');
  expect(outputs[2]?.[1]).toContain("<TargetFrameworks>net9.0;net10.0</TargetFrameworks>");
  expect(step.command).toContain(
    "dotnet restore project0/Prefetch.csproj --configfile NuGet.Config --packages /tmp/af-nuget",
  );
  expect(JSON.stringify([exec.mock.calls, step, outputs])).not.toMatch(
    /forged|Custom|Comment|PrivateAssets|Conditional|NoVersion|malicious|example\.test/,
  );
});

it("keeps private feeds offline and never loads arbitrary setup or custom origins", async () => {
  const { box, exec } = fixture([
    { path: "requirements.txt", text: "private-lib\n--extra-index-url https://private.test" },
    { path: "NuGet.Config", text: "hidden" },
    { path: "App.csproj", text: xml },
  ]);
  expect(
    await extraDownloads(
      box,
      ["pip install -r requirements.txt", "dotnet restore"],
      PACKAGE_ORIGIN,
    ),
  ).toEqual([]);
  expect(await extraDownloads(box, await commands(), "https://other.test")).toEqual([]);
  expect(exec).not.toHaveBeenCalled();
  expect(await extraDownloads(box, await commands(), PACKAGE_ORIGIN)).toEqual([]);
});

it("keeps all Python names offline if an include, constraint or unreadable input could choose the feed", async () => {
  const setup = await commands();
  for (const file of [
    ...[
      "-r private.txt",
      "-cprivate.txt",
      "--requirement=feed.txt",
      "--constraint private.txt",
      "--build-constraint private.txt",
      "--index-\\\nurl https://private.test",
    ].map((text) => ({ path: "requirements-dev.txt", text })),
    { path: "requirements-dev.txt", text: "link", mode: "120000" },
    { path: "requirements-dev.txt", text: "oversized", size: 300000 },
    { path: "requirements-dev.txt", text: "unreadable", fail: true },
    { path: "requirements-dev.txt", text: "invalid\0input" },
    { path: "pyproject.toml", text: "invalid" },
    { path: "pyproject.toml", text: "null" },
    { path: "pyproject.toml", text: '["valid",4]' },
    { path: "pyproject.toml", text: "[]", fail: true },
  ]) {
    const { box } = fixture([
      { path: "requirements.txt", text: "private-lib" },
      file,
      { path: "App.csproj", text: xml },
    ]);
    const steps = await extraDownloads(box, setup, PACKAGE_ORIGIN);
    expect(
      steps.map((step) => step.family),
      file.text,
    ).toEqual(["dotnet"]);
  }
});

it("keeps NuGet offline for indirect feeds and incomplete MSBuild inputs", async () => {
  const setup = await commands();
  for (const file of [
    {
      path: "Directory.Build.props",
      text: "<Project><PropertyGroup><RestoreSources>$(Feeds)</RestoreSources></PropertyGroup></Project>",
    },
    {
      path: "src/Directory.Build.targets",
      text: "<Project><RestoreAdditionalProjectSources>other</RestoreAdditionalProjectSources></Project>",
    },
    {
      path: "build/Restore.props",
      text: "<Project><RestoreConfigFile>custom.config</RestoreConfigFile></Project>",
    },
    { path: "Directory.Build.rsp", text: "-p:RestoreSources=private" },
    { path: "Directory.Build.props", text: "unreadable", fail: true },
    { path: "Directory.Build.targets", text: "oversized", size: 300000 },
    { path: "Directory.Build.props", text: "invalid\0input" },
    { path: "Directory.Build.props", text: "invalid" },
    { path: "Directory.Build.props", text: "<Project><PropertyGroup>" },
    { path: "Directory.Build.rsp", text: "@build.rsp" },
    { path: "Nested/link.csproj", text: xml, mode: "120000" },
  ]) {
    const { box } = fixture([
      { path: "App.csproj", text: xml },
      file,
      { path: "requirements.txt", text: "requests" },
    ]);
    const steps = await extraDownloads(box, setup, PACKAGE_ORIGIN);
    expect(
      steps.map((step) => step.family),
      file.path,
    ).toEqual(["python"]);
  }
});

it("leaves unsupported, missing or unbounded metadata for offline setup", async () => {
  const setup = await commands();
  for (const files of [
    [],
    [{ path: "pyproject.toml", text: "invalid" }],
    [{ path: "pyproject.toml", text: "null" }],
    [{ path: "pyproject.toml", text: "[]", fail: true }],
    [
      {
        path: "requirements.txt",
        text: Array.from({ length: 129 }, (_, i) => "pkg" + i).join("\n"),
      },
    ],
    Array.from({ length: 25 }, (_, i) => ({ path: i + ".csproj", text: xml })),
  ])
    expect(await extraDownloads(fixture(files).box, setup, PACKAGE_ORIGIN)).toEqual([]);
});
