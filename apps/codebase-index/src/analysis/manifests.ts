/** Build files: the packages that a repository publishes, and what it depends on. */

import { packageName } from "@af/codebase-index";
import { type Finds, type SourceFile } from "./finds";
import { below, child, everywhere, readXml, textIn, type Element } from "./xml";

const lines = (text: string) => text.split("\n").entries();
const version = (text: string | undefined) => {
  const plain = text?.trim() ?? "";
  return plain && plain.length <= 40 && !/[\s\0{}$]/.test(plain) ? plain : "";
};

/** The version of the language, so that "who is still on Java 8" has an answer. */
function runtime(finds: Finds, file: SourceFile, line: number, name: string, given?: string) {
  // Java counted 1.7, 1.8, 9.
  const plain = name === "java" ? given?.replace(/^1[._](?=\d)/, "") : given;
  if (version(plain)) finds.uses(packageName("runtime", name), file, line, version(plain));
}

/** Gradle looks a plugin up in a Maven repository, under a name made of its ID. */
function gradlePlugin(id = "") {
  const plugin = id.includes(".") && packageName("maven", `${id}:${id}.gradle.plugin`);
  return plugin ? { ...plugin, name: id } : undefined;
}

function readPom(file: SourceFile, finds: Finds) {
  const project = child(readXml(file.text), "project");
  if (!project) return;
  const parent = child(project, "parent");
  const group = textIn(project, "groupId") || textIn(parent, "groupId");
  const own = textIn(project, "version") || textIn(parent, "version");
  const properties = new Map(
    (child(project, "properties")?.children ?? []).map((entry) => [entry.name, entry.text.trim()]),
  );
  for (const prefix of ["project.", "pom.", ""]) {
    properties.set(prefix + "groupId", group);
    properties.set(prefix + "version", own);
  }
  const fill = (text: string) =>
    text.replace(/\$\{([\w.-]+)\}/g, (whole, name: string) => properties.get(name) ?? whole);
  const line = (element: Element) => file.source.lineAt(element.at);
  const at = (element: Element) =>
    packageName(
      "maven",
      fill(textIn(element, "groupId")) + ":" + fill(textIn(element, "artifactId")),
    );

  for (const entry of child(project, "properties")?.children ?? [])
    if (/^(?:(?:java|jdk)\.version|maven\.compiler\.(?:release|source|target))$/.test(entry.name))
      runtime(finds, file, line(entry), "java", fill(entry.text));
  finds.provides(
    packageName("maven", fill(group) + ":" + fill(textIn(project, "artifactId"))),
    file,
    line(child(project, "artifactId") ?? project),
    version(fill(own)),
  );
  if (parent)
    finds.uses(
      at(parent),
      file,
      line(parent),
      ["parent", version(textIn(parent, "version"))].filter(Boolean).join(" "),
    );
  for (const [name, note] of [
    ["dependencies", ""],
    ["dependencyManagement", "managed"],
  ] as const) {
    const list =
      name === "dependencies"
        ? below(project, "dependencies", "dependency")
        : below(project, "dependencyManagement", "dependencies", "dependency");
    for (const dependency of list) {
      const scope = textIn(dependency, "scope");
      finds.uses(
        at(dependency),
        file,
        line(dependency),
        [
          version(fill(textIn(dependency, "version"))),
          scope === "test" || scope === "import" ? scope : note,
        ]
          .filter(Boolean)
          .join(" "),
      );
    }
  }
  for (const plugin of below(project, "build", "plugins", "plugin"))
    if (textIn(plugin, "groupId")) finds.uses(at(plugin), file, line(plugin), "plugin");
}

/** Gradle writes `group:artifact:version` or its three parts by name. */
const COORDINATES = /["']([\w.-]+):([\w.-]+)(?::([\w.$+{}\-[\](), ]+?))?(?::[\w-]+)?(?:@\w+)?["']/g;
const PARTS =
  /group\s*[:=]\s*["']([\w.-]+)["']\s*,\s*(?:name|module)\s*[:=]\s*["']([\w.-]+)["'](?:\s*,\s*version\s*[:=]\s*["']([\w.+-]+)["'])?/g;

/** `id("org.springframework.boot") version "3.5.0"`. */
const PLUGINS = /\bid\s*\(?\s*["']([\w.-]+)["']\s*\)?(?:\s*version\s*\(?\s*["']([\w.+-]+)["'])?/g;
const JAVA =
  /(?:JavaLanguageVersion\.of|jvmToolchain)\s*\(\s*["']?(\d+)|(?:source|target)Compatibility\s*[=(]?\s*["']?(?:JavaVersion\.(?:VERSION_)?)?(\d[\d._]*)|JvmTarget\.JVM_(\d+)/g;

function readGradle(file: SourceFile, finds: Finds) {
  const { code, lineAt } = file.source;
  for (const { index, 1: id, 2: given } of code.matchAll(PLUGINS))
    finds.uses(
      gradlePlugin(id),
      file,
      lineAt(index),
      [version(given), "plugin"].filter(Boolean).join(" "),
    );
  for (const match of code.matchAll(JAVA))
    runtime(finds, file, lineAt(match.index), "java", match[1] ?? match[2] ?? match[3]);
  if (/\bgradlePlugin\b/.test(code))
    for (const { index, 1: id } of code.matchAll(/\bid\s*(?:=|\.set\()\s*["']([\w.-]+)["']/g))
      finds.provides(gradlePlugin(id), file, lineAt(index));
  for (const pattern of [COORDINATES, PARTS])
    for (const match of code.matchAll(pattern)) {
      const line = code.slice(code.lastIndexOf("\n", match.index) + 1, match.index);
      // `project(":core")` is a part of the same repository, and "http://host:port" is none.
      if (/\bproject\s*\(\s*$|exclude|url\s*[=(]?\s*$/.test(line)) continue;
      const [, group, artifact, given] = match;
      const kind = /^\s*(test\w*|\w+Test\w*)\b/.test(line)
        ? "test"
        : /classpath|plugin/.test(line)
          ? "plugin"
          : "";
      finds.uses(
        packageName("maven", group + ":" + artifact),
        file,
        lineAt(match.index),
        [version(given), kind].filter(Boolean).join(" "),
      );
    }
}

/** A Gradle project is called as its folder, or as the settings of the whole build say. */
function gradleProjects(files: Map<string, string>, finds: Finds) {
  const folder = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
  const group = (text: string) => /^[ \t]*group[ \t]*=?[ \t]*["']([\w.-]+)["']/m.exec(text)?.[1];
  const roots = [...files].filter(([path]) => /(?:^|\/)settings\.gradle(?:\.kts)?$/.test(path));
  for (const [path, text] of files) {
    if (!/(?:^|\/)build\.gradle(?:\.kts)?$/.test(path)) continue;
    const at = folder(path);
    const root = roots.find(([settings]) => at.startsWith(folder(settings)));
    const above =
      root &&
      [...files].find(
        ([build]) => folder(build) === folder(root[0]) && /build\.gradle/.test(build),
      );
    const name =
      /(?:artifactId|archivesBaseName|archivesName)\s*(?:=|\.set\()?\s*["']([\w.-]+)["']/.exec(
        text,
      )?.[1] ??
      (root && folder(root[0]) === at
        ? /rootProject\.name\s*=\s*["']([\w.-]+)["']/.exec(root[1])?.[1]
        : at.split("/").at(-2));
    const owner = group(text) ?? (above && group(above[1]));
    if (name && owner) finds.provides(packageName("maven", owner + ":" + name), { path }, 1);
  }
}

/** The version catalog of Gradle, `libs.versions.toml`. */
function readCatalog(file: SourceFile, finds: Finds) {
  const versions = new Map<string, string>();
  for (const [index, line] of lines(file.text)) {
    const [, name, plain] = /^\s*([\w.-]+)\s*=\s*["']([^"']+)["']/.exec(line) ?? [];
    if (name && plain && !plain.includes(":")) versions.set(name, plain);
    const module =
      /module\s*=\s*["']([\w.-]+:[\w.-]+)["']/.exec(line)?.[1] ??
      /group\s*=\s*["']([\w.-]+)["'].*?name\s*=\s*["']([\w.-]+)["']/
        .exec(line)
        ?.slice(1)
        .join(":") ??
      (plain && /^([\w.-]+:[\w.-]+):[\w.+-]+$/.exec(plain)?.[1]);
    const plugin = /\bid\s*=\s*["']([\w.-]+)["']/.exec(line)?.[1];
    if (!module && !plugin) continue;
    const given =
      versions.get(/version\.ref\s*=\s*["']([\w.-]+)["']/.exec(line)?.[1] ?? "") ??
      /version\s*=\s*["']([^"']+)["']/.exec(line)?.[1] ??
      plain?.split(":")[2];
    finds.uses(
      module ? packageName("maven", module) : gradlePlugin(plugin),
      file,
      index + 1,
      [version(given), module ? "" : "plugin"].filter(Boolean).join(" "),
    );
  }
}

const record = (value: unknown) =>
  (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<
    string,
    unknown
  >;

function readJsonManifest(file: SourceFile, finds: Finds, ecosystem: "npm" | "composer") {
  let manifest: Record<string, unknown>;
  try {
    manifest = record(JSON.parse(file.text));
  } catch {
    return;
  }
  // npm notes where it installed a package from. This is a copy, and its home is elsewhere.
  if (typeof manifest._resolved === "string") return;
  const line = (name: string, from = 0) => {
    const at = file.text.indexOf(`"${name}"`, from);
    return file.source.lineAt(Math.max(0, at));
  };
  if (typeof manifest.name === "string")
    finds.provides(
      packageName(ecosystem, manifest.name),
      file,
      line("name"),
      typeof manifest.version === "string" ? version(manifest.version) : "",
    );
  const { node, php } = record(ecosystem === "npm" ? manifest.engines : manifest.require);
  if (typeof node === "string") runtime(finds, file, line("engines"), "node", node);
  if (typeof php === "string") runtime(finds, file, line("php"), "php", php);
  const groups =
    ecosystem === "npm"
      ? [
          ["dependencies", ""],
          ["peerDependencies", "peer"],
          ["optionalDependencies", ""],
          ["devDependencies", "dev"],
        ]
      : [
          ["require", ""],
          ["require-dev", "dev"],
        ];
  for (const [group = "", note = ""] of groups) {
    const from = Math.max(0, file.text.indexOf(`"${group}"`));
    for (const [name, given] of Object.entries(record(manifest[group])))
      if (ecosystem === "npm" || name.includes("/"))
        finds.uses(
          packageName(ecosystem, name),
          file,
          line(name, from),
          [version(typeof given === "string" ? given : ""), note].filter(Boolean).join(" "),
        );
  }
}

function readDotnet(file: SourceFile, finds: Finds) {
  const project = readXml(file.text);
  const line = (element: Element) => file.source.lineAt(element.at);
  for (const name of ["PackageReference", "PackageVersion", "package"])
    for (const entry of everywhere(project, name)) {
      const { Include, Update, id, Version, version: small } = entry.attributes;
      finds.uses(
        packageName("nuget", Include ?? Update ?? id ?? ""),
        file,
        line(entry),
        version(Version ?? small ?? textIn(entry, "Version")),
      );
    }
  for (const name of ["TargetFramework", "TargetFrameworks", "TargetFrameworkVersion"])
    for (const entry of everywhere(project, name))
      for (const given of entry.text.split(";")) runtime(finds, file, line(entry), "dotnet", given);
  if (!/\.(?:cs|fs|vb)proj$/.test(file.path)) return;
  const [named] = [...everywhere(project, "PackageId"), ...everywhere(project, "AssemblyName")];
  const name = named?.text.trim();
  const own = file.path.slice(file.path.lastIndexOf("/") + 1).replace(/\.\w+$/, "");
  finds.provides(
    packageName("nuget", name && !name.includes("$") ? name : own),
    file,
    named ? line(named) : 1,
    // Below a reference it is the version of that one.
    version(below(child(project, "Project"), "PropertyGroup", "Version")[0]?.text),
  );
}

/** `name>=1.2`, `name[extra]==1.0; python_version > "3"`, `name @ git+https://…`. */
const REQUIREMENT = /^([A-Za-z][\w.-]*)(?:\[[^\]]*\])?\s*((?:[=<>!~]=?|===)\s*[\w.*+!-]+)?/;

function readRequirements(file: SourceFile, finds: Finds) {
  for (const [index, line] of lines(file.text)) {
    const [, name, given = ""] = REQUIREMENT.exec(line.trim()) ?? [];
    if (name && !/^(?:https?|git)$/i.test(name))
      finds.uses(packageName("pypi", name), file, index + 1, version(given.replace(/\s/g, "")));
  }
}

/** The tables of TOML files, one entry per line. Longer lists go on until their bracket closes. */
function readTomlManifest(file: SourceFile, finds: Finds) {
  let section = "";
  let list = "";
  for (const [index, line] of lines(file.source.code)) {
    const heading = /^\s*\[+([^\]]+)\]+\s*$/.exec(line)?.[1];
    if (heading) {
      section = heading.replaceAll('"', "").trim();
      list = "";
      continue;
    }
    const [, key, rest = ""] = /^\s*["']?([\w@/.-]+)["']?\s*=\s*(.*)$/.exec(line) ?? [];
    if (/\/pyproject\.toml$|^pyproject\.toml$/.test(file.path)) {
      if (key === "requires-python" || (key === "python" && section.endsWith("dependencies")))
        runtime(finds, file, index + 1, "python", /["']([^"']+)["']/.exec(rest)?.[1]);
      if (key && /^(?:project|tool\.poetry)$/.test(section) && key === "name")
        finds.provides(packageName("pypi", rest.replace(/["',]/g, "")), file, index + 1);
      if (
        /^tool\.poetry\.(?:\w+\.)*(?:[\w-]*dependencies)$/.test(section) &&
        key &&
        key !== "python"
      )
        finds.uses(
          packageName("pypi", key),
          file,
          index + 1,
          version(/["']([^"']+)["']/.exec(rest)?.[1]),
        );
      if (key)
        list =
          key === "dependencies" || /optional-dependencies|dependency-groups/.test(section)
            ? key
            : "";
      if (
        list &&
        (section === "project" || /optional-dependencies|dependency-groups/.test(section))
      )
        for (const [, text] of line.matchAll(/["']([^"']+)["']/g)) {
          const [, name, given = ""] = REQUIREMENT.exec(text!) ?? [];
          if (name) finds.uses(packageName("pypi", name), file, index + 1, version(given));
        }
      if (/\]\s*,?\s*$/.test(line)) list = "";
    } else {
      if (section === "package" && key === "name")
        finds.provides(packageName("cargo", rest.replace(/["']/g, "")), file, index + 1);
      if (/(?:^|\.)(?:dev-|build-)?dependencies$/.test(section) && key)
        finds.uses(
          packageName("cargo", key),
          file,
          index + 1,
          version(/["']([^"']+)["']/.exec(rest)?.[1]),
        );
    }
  }
}

function readSetupPy(file: SourceFile, finds: Finds) {
  const { code, lineAt } = file.source;
  const name = /\bname\s*=\s*["']([\w.-]+)["']/.exec(code);
  if (name && /\bsetup\s*\(/.test(code))
    finds.provides(packageName("pypi", name[1]!), file, lineAt(name.index));
  for (const list of code.matchAll(/(?:install_requires|tests_require)\s*=\s*\[([^\]]*)\]/g))
    for (const [, text] of list[1]!.matchAll(/["']([^"']+)["']/g)) {
      const [, needed, given = ""] = REQUIREMENT.exec(text!) ?? [];
      if (needed) finds.uses(packageName("pypi", needed), file, lineAt(list.index), version(given));
    }
}

function readGoMod(file: SourceFile, finds: Finds) {
  let inside = false;
  for (const [index, line] of lines(file.text)) {
    const own = /^module\s+(\S+)/.exec(line)?.[1];
    if (own) finds.provides(packageName("go", own), file, index + 1);
    runtime(finds, file, index + 1, "go", /^go\s+(\d\S*)/.exec(line)?.[1]);
    if (/^require\s*\(/.test(line)) inside = true;
    else if (inside && /^\)/.test(line)) inside = false;
    const [, name, given] =
      (inside ? /^\s*(\S+)\s+(v\S+)/ : /^require\s+(\S+)\s+(v\S+)/).exec(line) ?? [];
    if (name && !/\/\/\s*indirect/.test(line))
      finds.uses(packageName("go", name), file, index + 1, version(given));
  }
}

function readRuby(file: SourceFile, finds: Finds) {
  for (const [index, line] of lines(file.source.code)) {
    const own = /\.name\s*=\s*["']([\w.-]+)["']/.exec(line)?.[1];
    if (own && file.path.endsWith(".gemspec"))
      finds.provides(packageName("gem", own), file, index + 1);
    runtime(finds, file, index + 1, "ruby", /^\s*ruby\s+["']([^"']+)["']/.exec(line)?.[1]);
    const [, name, given] =
      /^\s*(?:gem|\w+\.add_(?:runtime_|development_)?dependency)[\s(]+["']([\w.-]+)["'](?:\s*,\s*["']([^"']+)["'])?/.exec(
        line,
      ) ?? [];
    if (name)
      finds.uses(packageName("gem", name), file, index + 1, version(given?.replace(/\s/g, "")));
  }
}

/** `"org" %% "artifact" % "1.0"` of sbt. The Scala version that `%%` adds is left out. */
function readSbt(file: SourceFile, finds: Finds) {
  const { code, lineAt } = file.source;
  for (const match of code.matchAll(
    /["']([\w.-]+)["']\s*%%?%?\s*["']([\w.-]+)["']\s*%\s*(?:["']([^"']+)["']|\w)/g,
  ))
    finds.uses(
      packageName("maven", match[1] + ":" + match[2]),
      file,
      lineAt(match.index),
      version(match[3]),
    );
  const owner = /\borganization\s*:=\s*["']([\w.-]+)["']/.exec(code);
  const name =
    /^[ \t]*name[ \t]*:=[ \t]*["']([\w.-]+)["']/m.exec(code) ??
    /\bappName\s*=\s*["']([\w.-]+)["']/.exec(code);
  if (owner && name)
    finds.provides(packageName("maven", owner[1] + ":" + name[1]), file, lineAt(name.index));
}

function readChart(file: SourceFile, document: unknown, finds: Finds) {
  const { name, version: own, dependencies } = record(document);
  if (typeof name === "string") {
    const at = file.text.search(/^name:/m);
    finds.provides(
      packageName("helm", name),
      file,
      file.source.lineAt(Math.max(0, at)),
      typeof own === "string" ? version(own) : "",
    );
  }
  for (const entry of Array.isArray(dependencies) ? dependencies : []) {
    const needed = record(entry);
    if (typeof needed.name !== "string") continue;
    const at = file.text.indexOf("name: " + needed.name, file.text.indexOf("dependencies:"));
    finds.uses(
      packageName("helm", needed.name),
      file,
      file.source.lineAt(Math.max(0, at)),
      typeof needed.version === "string" ? version(needed.version) : "",
    );
  }
}

/** `.nvmrc` and the like, which hold a version alone, and `.tool-versions` with one per line. */
function readVersions(file: SourceFile, finds: Finds) {
  const [, tool] = /\.(\w+)-version$/.exec(file.path) ?? [];
  const only = file.path.endsWith(".nvmrc") ? "node" : tool;
  for (const [index, line] of lines(file.text)) {
    const [, name, given] =
      /^\s*(java|node|python|ruby|go)(?:js|lang)?[\s=]+(\S+)/.exec(line) ?? [];
    if (only && index === 0) runtime(finds, file, 1, only, line.trim().replace(/^v(?=\d)/, ""));
    else if (name) runtime(finds, file, index + 1, name, given);
  }
}

const READERS: [RegExp, (file: SourceFile, finds: Finds) => void][] = [
  [/(?:^|[/.])pom(?:\.xml)?$|\.pom$/, readPom],
  [/\.gradle(?:\.kts)?$/, readGradle],
  [/(?:^|\/)buildSrc\/.*\.kt$/, readGradle],
  [/\.versions\.toml$/, readCatalog],
  [/(?:^|\/)package\.json$/, (file, finds) => readJsonManifest(file, finds, "npm")],
  [/(?:^|\/)composer\.json$/, (file, finds) => readJsonManifest(file, finds, "composer")],
  [
    /\.(?:cs|fs|vb)proj$|(?:^|\/)(?:packages\.config|Directory\.(?:Packages|Build)\.props)$/,
    readDotnet,
  ],
  [
    /(?:^|\/)[\w-]*requirements[\w.-]*\.(?:txt|in)$|(?:^|\/)requirements\/[\w.-]+\.txt$/,
    readRequirements,
  ],
  [/(?:^|\/)(?:pyproject|Cargo)\.toml$/, readTomlManifest],
  [/(?:^|\/)\.(?:nvmrc|\w+-versions?|sdkmanrc)$/, readVersions],
  [/(?:^|\/)setup\.py$/, readSetupPy],
  [/(?:^|\/)go\.mod$/, readGoMod],
  [/(?:^|\/)Gemfile$|\.gemspec$/, readRuby],
  [/\.sbt$|(?:^|\/)project\/[\w-]*(?:Dependencies|Build)\w*\.scala$/, readSbt],
];

/** Reads the build files of one repository, one after the other. */
export function manifestReader(finds: Finds) {
  const gradle = new Map<string, string>();
  finds.later(() => gradleProjects(gradle, finds));
  return {
    read(file: SourceFile, documents: unknown[]) {
      if (/\.gradle(?:\.kts)?$/.test(file.path)) gradle.set(file.path, file.source.code);
      if (/(?:^|\/)Chart\.ya?ml$/.test(file.path)) readChart(file, documents[0], finds);
      for (const [name, reader] of READERS)
        if (name.test(file.path)) {
          reader(file, finds);
          return;
        }
    },
  };
}
