import { PACKAGE_ORIGIN, type PackageDownload, type Sandbox } from "../ports/sandbox";
import { shellQuote } from "./shell";
import { privateDotnetRestore } from "./verify";

type Download = Omit<PackageDownload, "family"> & { family: "python" | "dotnet" };
const scratch =
  'umask 077; dir=$(mktemp -d /tmp/af-prefetch.XXXXXXXX); cd "$dir"; export HOME="$dir"';

// Only generated data goes to the scratch directory. No checkout path, XML
// fragment, requirements-file option or shell syntax is taken from a project.
function write(name: string, text: string) {
  return "printf %s " + shellQuote(Buffer.from(text).toString("base64")) + " | base64 -d > " + name;
}

// Use the interpreter in the approved Python image only as a TOML parser.
// The input is a regular git object, not an import or a build backend.
const projectDeps = `import json, sys, tomllib
data = tomllib.load(sys.stdin.buffer)
if any(k in data.get("tool", {}) for k in ("uv", "poetry", "pdm", "pip")):
    sys.exit(2)
project = data.get("project", {})
extras = project.get("optional-dependencies", {})
deps = project.get("dependencies", []) + extras.get("dev", []) + extras.get("test", [])
print(json.dumps(deps))`;

// Includes and constraints can configure pip for the entire install. Don't
// follow them or send the other names to PyPI without knowing their source.
function requirements(text: string, toml: boolean): string[] | undefined {
  if (toml) {
    try {
      const deps: unknown = JSON.parse(text);
      if (Array.isArray(deps) && deps.every((d) => typeof d === "string")) return deps;
    } catch {
      // The pinned project couldn't be parsed.
    }
    return;
  }
  const lines = text.replace(/\\\r?\n/g, "").split(/\r?\n/);
  const source =
    /(?:^|\s)(?:--(?:extra-index-url|index-url|no-index|find-links|trusted-host|requirement|constraint|build-constraint)|-[ifrc])/i;
  return lines.some((line) => source.test(line.replace(/(?:^|\s)#.*$/, ""))) ? undefined : lines;
}

function requirement(line: string) {
  if (line.length > 1024) return;
  const value = line.replace(/\s+#.*$/, "").trim();
  if (value.length > 256) return;
  // Named requirements with optional extras and simple version constraints.
  // Leave URL, path, include, marker and continuation handling to offline setup.
  const match = /^([a-z0-9][a-z0-9._-]*(?:\[[a-z0-9_.-]+(?:,[a-z0-9_.-]+)*\])?)(.*)$/i.exec(value);
  if (!match) return;
  const versions = match[2]!.trim();
  if (
    versions &&
    !versions.split(",").every((v) => /^(?:==|~=|!=|[<>]=?)\s*\d[a-z0-9.+!*-]*$/i.test(v.trim()))
  )
    return;
  return value;
}

function wheels(deps: Set<string>, origin: string): Download {
  return {
    family: "python",
    env: { PIP_FIND_LINKS: "/opt/wheels /tmp/af-wheels", PIP_NO_INDEX: "1" },
    command: [
      scratch,
      "mkdir /tmp/af-wheels",
      write("requirements.txt", [...deps].join("\n") + "\n"),
      "unset PIP_NO_INDEX PIP_FIND_LINKS",
      "PIP_CONFIG_FILE=/dev/null python -I -m pip --isolated download --only-binary=:all: --disable-pip-version-check --no-cache-dir --no-input --retries 1 --dest /tmp/af-wheels --index-url " +
        origin +
        "/simple -r requirements.txt",
    ].join("\n"),
  };
}

function references(source: string) {
  const frameworks =
    /<TargetFrameworks?>\s*(net\d{1,2}\.\d(?:;net\d{1,2}\.\d)*)\s*<\/TargetFrameworks?>/i.exec(
      source,
    )?.[1];
  if (!frameworks || frameworks.length > 128) return;
  const refs = new Set<string>();
  for (const tag of source.matchAll(/<PackageReference\s+([^<>]{1,1024})>/gi)) {
    const attrs = tag[1]!;
    const id = /(?:^|\s)Include\s*=\s*"([a-z0-9_][a-z0-9_.-]{0,99})"/i.exec(attrs)?.[1];
    const version = /(?:^|\s)Version\s*=\s*"(\d+(?:\.\d+){1,3}(?:-[a-z0-9.-]+)?)"/i.exec(
      attrs,
    )?.[1];
    if (!id || !version || version.length > 64 || /\bCondition\s*=/i.test(attrs)) continue;
    refs.add('<PackageReference Include="' + id + '" Version="' + version + '" />');
  }
  if (!refs.size || refs.size > 128) return;
  return (
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFrameworks>' +
    frameworks +
    "</TargetFrameworks></PropertyGroup><ItemGroup>" +
    [...refs].join("") +
    "</ItemGroup></Project>"
  );
}

function nuget(projects: Set<string>, origin: string): Download {
  const config =
    '<configuration><packageSources><clear/><add key="public" value="' +
    origin +
    '/v3/index.json" allowInsecureConnections="true" /></packageSources></configuration>';
  return {
    family: "dotnet",
    env: {},
    command: [
      scratch,
      'export DOTNET_CLI_HOME="$dir" DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE=true',
      "mkdir /tmp/af-nuget",
      write("NuGet.Config", config),
      ...[...projects].flatMap((project, i) => [
        "mkdir project" + i,
        write("project" + i + "/Prefetch.csproj", project),
        "dotnet restore project" +
          i +
          "/Prefetch.csproj --configfile NuGet.Config --packages /tmp/af-nuget -p:NuGetAudit=false --disable-build-servers",
      ]),
    ].join("\n"),
  };
}

/** Read only regular files from the pinned HEAD. The working tree and index
 * may already contain a draft, and never choose the public package requests. */
export async function extraDownloads(
  box: Sandbox,
  commands: readonly string[],
  origin: string,
): Promise<Download[]> {
  const pip = commands.some((c) =>
    c.startsWith(
      "test ! -e .venv && test ! -L .venv && python -m venv --system-site-packages .venv && .venv/bin/python -m pip install --no-index ",
    ),
  );
  const dotnet = commands.includes(privateDotnetRestore());
  if ((!pip && !dotnet) || origin !== PACKAGE_ORIGIN) return [];
  const listing = await box.exec(
    "set -o pipefail; git --no-replace-objects ls-tree -rlz HEAD | head -c 2097153",
    {
      timeoutMs: 10000,
    },
  );
  if (
    listing.exitCode !== 0 ||
    listing.timedOut ||
    listing.stdout.length > 2097152 ||
    !listing.stdout.endsWith("\0")
  )
    return [];
  const dependencies = new Set<string>();
  const projects = new Set<string>();
  let reads = 0;
  let skipPython = false;
  let skipDotnet = false;
  for (const entry of listing.stdout.split("\0")) {
    if (!entry) continue;
    const tab = entry.indexOf("\t");
    if (tab < 0) return [];
    const path = entry.slice(tab + 1);
    if (/(?:^|\/)(?:pip\.conf|pip\.ini|\.pypirc)$/i.test(path)) skipPython = true;
    if (/(?:^|\/)nuget\.config$/i.test(path)) skipDotnet = true;
    const toml = path === "pyproject.toml";
    const python = pip && !skipPython && (toml || /^requirements(?:-dev)?\.txt$/.test(path));
    const project = /\.(?:[cf]sproj|vbproj)$/i.test(path);
    const response = /(?:^|\/)(?:Directory\.Build|MSBuild)\.rsp$/i.test(path);
    // Shared and imported MSBuild files can set feeds for other projects.
    // They are never used to generate package requests themselves.
    if (
      !python &&
      !(dotnet && !skipDotnet && (project || response || /\.(?:props|targets)$/i.test(path)))
    )
      continue;
    if (++reads > 24) return [];
    const record = /^100(?:644|755) blob ([a-f0-9]{40}(?:[a-f0-9]{24})?) +(\d+)$/.exec(
      entry.slice(0, tab),
    );
    const read =
      record &&
      Number(record[2]) <= 128 * 1024 &&
      (await box.exec(
        "git --no-replace-objects cat-file blob " +
          record[1] +
          (toml ? " | (cd /tmp && python -I -S -c " + shellQuote(projectDeps) + ")" : ""),
        { timeoutMs: 10000 },
      ));
    if (
      !read ||
      read.exitCode !== 0 ||
      read.timedOut ||
      read.stdout.includes("\0") ||
      read.stdout.includes("\ufffd")
    ) {
      if (python) skipPython = true;
      else skipDotnet = true;
      continue;
    }
    if (python) {
      const lines = requirements(read.stdout, toml);
      if (!lines) {
        skipPython = true;
        continue;
      }
      for (const line of lines) {
        const spec = requirement(line);
        if (spec) dependencies.add(spec);
      }
    } else {
      const text = read.stdout.replace(/<!--[\s\S]*?-->/g, "");
      if (
        /\b(?:Restore(?:Sources|AdditionalProjectSources|ConfigFile|FallbackFolders|AdditionalProjectFallbackFolders)|NuGetConfigFile)\b/i.test(
          text,
        ) ||
        (response
          ? /(?:^|\s)(?:@|--(?:source|configfile)\b)/i.test(text)
          : !/<Project\b/i.test(text) || !/(?:<\/Project\s*>|<Project\b[^<>]*\/>)\s*$/i.test(text))
      ) {
        skipDotnet = true;
        continue;
      }
      const generated = project && references(text);
      if (generated) projects.add(generated);
    }
  }
  const steps: Download[] = [];
  if (!skipPython && dependencies.size && dependencies.size <= 128)
    steps.push(wheels(dependencies, origin));
  if (!skipDotnet && projects.size) steps.push(nuget(projects, origin));
  // Bound the single environment variable carrying the trusted fetch command.
  return steps.filter((step) => step.command.length <= 64000);
}
