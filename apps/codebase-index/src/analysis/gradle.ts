/** Gradle builds: what they publish, and what they need. Any file can hold a version of another. */

import { packageName } from "@af/codebase-index";
import { type Finds, type SourceFile } from "./finds";
import { createValues, runtime, version } from "./versions";

/** Its own files, and the code of the plugins that a build has for itself. */
export const isGradle = (path: string) =>
  /\.gradle(?:\.kts)?$|\.versions\.toml$|(?:^|\/)gradle\.properties$|(?:^|\/)(?:buildSrc|build-?logic)\/.*\.(?:kt|java|groovy)$/i.test(
    path,
  );

/** `limits = "1.2"`, `limits: "1.2"` or `"limits" to "1.2"` of a list, `val limits by extra("1.2")`. */
const NAMED =
  /([A-Za-z_][\w-]*)["'\])]*(?:\s*:\s*String)?(?:\s*[:=,]\s*|\s+to\s+|\s+by\s+extra\s*[({]\s*)(?:["']([\w.+-]+)["']|(\d+(?:\.\d+)*)(?![\w.]))/g;
const PROPERTY = /^[ \t]*([\w.-]+)[ \t]*[=:][ \t]*(\S+)[ \t]*$/gm;

/** `group:artifact:version` or its three parts by name. The version can be the name of one. */
const COORDINATES =
  /["']([\w.-]+):([\w.-]+)(?::([\w.$+{}\-[\](), ]*?))?(?::[\w-]+)?(?:@\w+)?["'](?:\s*\+\s*([\w.]+))?/g;
const PARTS =
  /group\s*[:=]\s*["']([\w.-]+)["']\s*,\s*(?:name|module)\s*[:=]\s*["']([\w.-]+)["'](?:\s*,\s*version\s*[:=]\s*(?:["']([^"'\n]+)["']|([\w.]+)))?/g;

/** `id("org.springframework.boot") version "3.5.0"`. */
const PLUGINS =
  /\bid\s*(?:\(\s*)?["']([\w.-]+)["'](?:\s*\))?(?:\s*version\s*(?:\(\s*)?(?:["']([^"'\n]+)["']|([\w.]+)))?/g;
/** The plugins and scripts that a file applies, by whatever name it calls them. */
const APPLIED =
  /\bid\s*(?:\(\s*)?["']([\w.-]+)["']|^[^`\n]*`([\w.-]+)`|\bplugin\s*[:=]\s*["']([\w.-]+)["']|\bfrom\s*[:=(]\s*["'](?:[^"'\n]*\/)?([\w.-]+?)\.gradle(?:\.kts)?["']/gm;
const JAVA =
  /(?:JavaLanguageVersion\.of|jvmToolchain)\s*\(\s*["']?([\w.]+(?:\(\)[\w.]*)*)|(?:source|target)Compatibility\s*(?:[=(]\s*)?["']?(?:JavaVersion\.(?:VERSION_|toVersion\s*\(\s*["']?)?)?([\w.]+)|JvmTarget\.JVM_(\d+)/g;

/** A line that gives the group of a project, or of what it publishes. */
const GROUP =
  /^([ \t]*)(?:(?:project|rootProject)\.)?(group|groupId)\b[ \t]*(?:=|\.set\()?[ \t]*(?:["']([\w.-]+)["']|([A-Za-z_][\w.]*))\)?[,;]?[ \t]*$/gm;

const folder = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

/** Gradle looks a plugin up in a Maven repository, under a name made of its ID. */
function pluginName(id = "") {
  const plugin = id.includes(".") && packageName("maven", `${id}:${id}.gradle.plugin`);
  return plugin ? { ...plugin, name: id } : undefined;
}

/** Reads the Gradle files of a repository. `repository` is what its checkout is called. */
export function gradleReader(finds: Finds, repository: string) {
  const files = new Map<string, string>();
  const values = createValues();
  /** The scripts that a build can apply, by name. */
  const scripts = new Map<string, string>();
  /** The build file of each plugin that is made of code, by its ID. */
  const coded = new Map<string, string>();
  /** The group that the code beside such a build file gives. */
  const groups = new Map<string, string | undefined>();
  finds.later(projects);

  /** What `limits`, `versions.limits` or `libs.versions.limits.get()` stands for. */
  function valueOf(path: string, expression: string) {
    const names = expression.replace(/(?:\.\w+\(\))+$/, "").split(".");
    for (const index of names.keys()) {
      const value = values.of(path, names.slice(index).join("."));
      if (value) return value;
    }
    return;
  }

  function dependencies(file: SourceFile) {
    const { code, lineAt } = file.source;
    /** The version that a name stands for. Other texts can stand beside the same name. */
    const named = (name: string) => {
      const value = valueOf(file.path, name) ?? "";
      return /^\d/.test(value) ? value : undefined;
    };
    const filled = (text = "", name = "") =>
      version(
        name
          ? named(name)
          : text.replace(
              /\$\{([^{}]*)\}|\$(\w+)/g,
              (whole, inside: string | undefined, plain: string) => named(inside ?? plain) ?? whole,
            ),
      );
    for (const { index, 1: id, 2: text, 3: name } of code.matchAll(PLUGINS))
      finds.uses(
        pluginName(id),
        file,
        lineAt(index),
        [filled(text, name), "plugin"].filter(Boolean).join(" "),
      );
    for (const match of code.matchAll(JAVA)) {
      const given = match[1] ?? match[2] ?? match[3] ?? "";
      runtime(finds, file, lineAt(match.index), "java", /^\d/.test(given) ? given : named(given));
    }
    for (const pattern of [COORDINATES, PARTS])
      for (const match of code.matchAll(pattern)) {
        const line = code.slice(code.lastIndexOf("\n", match.index) + 1, match.index);
        // `project(":core")` is a part of the same repository, and "http://host:port" is none.
        if (/\bproject\s*\(\s*$|exclude|url\s*[=(]?\s*$/.test(line)) continue;
        const [, group, artifact, text, name] = match;
        const kind = /^\s*(test\w*|\w+Test\w*)\b/.test(line)
          ? "test"
          : /classpath|plugin/.test(line)
            ? "plugin"
            : "";
        finds.uses(
          packageName("maven", group + ":" + artifact),
          file,
          lineAt(match.index),
          [filled(text, name), kind].filter(Boolean).join(" "),
        );
      }
  }

  /** The group that a file gives. That of a task is a word such as "verification", further in. */
  function givenGroup(path: string) {
    const found: Record<string, string> = {};
    for (const [, indent, word, text, name = ""] of (files.get(path) ?? "").matchAll(GROUP)) {
      const group = text ?? valueOf(path, name);
      if (group && (group.includes(".") || !indent)) found[word!] ??= group;
    }
    return found.groupId ?? found.group;
  }

  /** The one group that the code of a build gives, whose plugins pass it on. */
  function codeGroup(at: string) {
    const code = [...files.keys()].filter(
      (path) => path.startsWith(at) && /\.(?:kt|java|groovy)$/.test(path),
    );
    const groups = new Set(code.map(givenGroup).filter((group) => group !== undefined));
    return groups.size === 1 ? [...groups][0] : undefined;
  }

  /** The group of a project: that of its own file, or else of a plugin of the same repository. */
  function groupOf(path: string, seen = new Set<string>()): string | undefined {
    if (seen.has(path)) return;
    seen.add(path);
    const own = givenGroup(path);
    if (own) return own;
    for (const names of (files.get(path) ?? "").matchAll(APPLIED)) {
      const id = names.slice(1).find(Boolean)!;
      const script = scripts.get(id);
      const group = script ? groupOf(script, seen) : groups.get(coded.get(id) ?? "");
      if (group) return group;
    }
    return;
  }

  /** A project is called as its folder, or as the settings of the whole build say. */
  function projects() {
    for (const path of new Set(coded.values())) groups.set(path, codeGroup(folder(path)));
    const settings = [...files]
      .filter(([path]) => /(?:^|\/)settings\.gradle(?:\.kts)?$/.test(path))
      .sort(([a], [b]) => folder(b).length - folder(a).length);
    for (const [path, text] of files) {
      if (!/(?:^|\/)build\.gradle(?:\.kts)?$/.test(path) || /(?:^|\/)buildSrc\//.test(path))
        continue;
      const at = folder(path);
      const [root = "", build = ""] =
        settings.find(([other]) => at.startsWith(folder(other))) ?? [];
      const above = [...files.keys()].find(
        (other) => folder(other) === folder(root) && /(?:^|\/)build\.gradle/.test(other),
      );
      const group =
        groupOf(path) ??
        (above && groupOf(above)) ??
        values.own(folder(root) + "gradle.properties", "group");
      if (!group) continue;
      const name =
        /(?:artifactId|archivesBaseName|archivesName)\s*(?:(?:=|\.set\()\s*)?["']([\w.-]+)["']/.exec(
          text,
        )?.[1] ??
        (at === folder(root) && /rootProject\.name\s*=\s*["']([\w.-]+)["']/.exec(build)?.[1]);
      finds.provides(
        packageName("maven", group + ":" + (name || at.split("/").at(-2) || repository)),
        { path },
        1,
      );
    }
  }

  return (file: SourceFile) => {
    const { code, lineAt } = file.source;
    files.set(file.path, code);
    if (file.path.endsWith(".properties")) {
      for (const [, name, value] of file.text.matchAll(PROPERTY))
        values.add(file.path, name!, value!);
      return;
    }
    if (file.path.endsWith(".toml")) return readCatalog(file);
    for (const [, name, text, number] of code.matchAll(NAMED))
      values.add(file.path, name!, text ?? number!);
    // A script is a plugin called as its file, or as its package and file.
    const plugin = /(?:^|\/)src\/main\/(?:kotlin|groovy)\/(.+)\.gradle(?:\.kts)?$/
      .exec(file.path)?.[1]
      ?.replaceAll("/", ".");
    if (plugin) finds.provides(pluginName(plugin), file, 1);
    const script = plugin ?? /([\w.-]+?)\.gradle(?:\.kts)?$/.exec(file.path)?.[1];
    if (script && !/^(?:build|settings)$/.test(script)) scripts.set(script, file.path);
    if (/\bgradlePlugin\b/.test(code))
      for (const { index, 1: id } of code.matchAll(/\bid\s*(?:=|\.set\()\s*["']([\w.-]+)["']/g)) {
        finds.provides(pluginName(id), file, lineAt(index));
        coded.set(id!, file.path);
      }
    finds.later(() => dependencies(file));
  };

  /** The version catalog, `libs.versions.toml`. */
  function readCatalog(file: SourceFile) {
    const versions = new Map<string, string>();
    for (const [index, line] of file.text.split("\n").entries()) {
      const [, name, plain] = /^\s*([\w.-]+)\s*=\s*["']([^"']+)["']/.exec(line) ?? [];
      if (name && plain && !plain.includes(":")) {
        versions.set(name, plain);
        values.add(file.path, name, plain);
      }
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
        module ? packageName("maven", module) : pluginName(plugin),
        file,
        index + 1,
        [version(given), module ? "" : "plugin"].filter(Boolean).join(" "),
      );
    }
  }
}
