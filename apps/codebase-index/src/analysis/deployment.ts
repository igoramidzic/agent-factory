/** How a repository is built and deployed: images, pipelines and modules of other projects. */

import { imageName, projectName, serviceName, topicName } from "@af/codebase-index";
import { type Finds, type SourceFile } from "./finds";
import { tagOf } from "./settings-files";

const record = (value: unknown) =>
  (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<
    string,
    unknown
  >;
const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** The project path in the address of a Git repository. */
export function projectOf(address: string) {
  const plain = address
    .replace(/^git::/, "")
    .replace(/\?.*$/, "")
    .replace(/^(?:https?|ssh|git):\/\/(?:[^@/]*@)?[^/]+\//, "")
    .replace(/^[\w.-]+@[\w.-]+:/, "")
    // Terraform names a folder after two slashes.
    .replace(/\/\/.*$/, "")
    .replace(/\.git$/, "");
  return plain === address.trim() && !/^[\w.-]+(?:\/[\w.-]+)+$/.test(plain)
    ? undefined
    : projectName(plain);
}

function readDockerfile(file: SourceFile, finds: Finds) {
  const { code, lineAt } = file.source;
  const values = new Map(
    [...code.matchAll(/^[ \t]*ARG[ \t]+(\w+)=["']?([^\s"']+)/gim)].map((match) => [
      match[1]!,
      match[2]!,
    ]),
  );
  const stages = new Set<string>();
  for (const match of code.matchAll(
    /^[ \t]*FROM[ \t]+(?:--\w+=\S+[ \t]+)*([^\s-]\S*)(?:[ \t]+AS[ \t]+(\S+))?/gim,
  )) {
    const image = match[1]!.replace(
      /\$\{?(\w+)(?::-([^}]*))?\}?/g,
      (whole, name: string, otherwise: string | undefined) =>
        values.get(name) ?? otherwise ?? whole,
    );
    if (!stages.has(image.toLowerCase()) && !image.includes("$") && image !== "scratch")
      finds.uses(imageName(image), file, lineAt(match.index), tagOf(image));
    if (match[2]) stages.add(match[2].toLowerCase());
  }
}

/** Where a word first stands in the file. YAML documents do not say where a value came from. */
const lineOf = (file: SourceFile, word: string) =>
  file.source.lineAt(Math.max(0, file.text.indexOf(word)));

function readGitLabPipeline(file: SourceFile, document: unknown, finds: Finds) {
  const pipeline = record(document);
  for (const entry of list(pipeline.include)) {
    const { project, component, ref } = record(entry);
    for (const name of [
      text(project),
      text(component).replace(/^\$?\{?[\w.]+\}?\/|\/[^/]*$|@.*$/g, ""),
    ])
      if (name)
        finds.uses(
          projectName(name),
          file,
          lineOf(file, name),
          ["pipeline", text(ref)].filter(Boolean).join(" "),
        );
  }
  for (const job of Object.values(pipeline)) {
    const { trigger, needs } = record(job);
    const started = text(trigger) || text(record(trigger).project);
    if (started)
      finds.uses(projectName(started), file, lineOf(file, started), "starts its pipeline");
    for (const need of list(needs)) {
      const name = text(record(need).project);
      if (name) finds.uses(projectName(name), file, lineOf(file, name), "artifacts");
    }
  }
}

const RUNS =
  /^(?:Service|Deployment|StatefulSet|DaemonSet|CronJob|Application|DeploymentConfig|Route|Ingress|HTTPRoute|HelmRelease|VirtualService)$/;

/** What is deployed under which name, from Kubernetes manifests and charts. */
function readManifest(file: SourceFile, document: unknown, finds: Finds) {
  const { kind, metadata, spec, nameOverride, fullnameOverride } = record(document);
  if (/(?:Topic|Queue)$/.test(text(kind))) {
    const name =
      text(record(spec).topicName) || text(record(spec).name) || text(record(metadata).name);
    if (name) finds.provides(topicName(name), file, lineOf(file, name), text(kind));
    return;
  }
  const names = [
    RUNS.test(text(kind)) && text(record(metadata).name),
    text(nameOverride),
    text(fullnameOverride),
  ];
  for (const name of names)
    if (name) finds.provides(serviceName(name), file, lineOf(file, name), text(kind) || "chart");
}

function readTerraform(file: SourceFile, finds: Finds) {
  const { code, lineAt } = file.source;
  for (const match of code.matchAll(
    /\bresource\s+"\w*_(?:topic|queue)"\s+"[^"\n]+"\s*\{[^{}]*?\b(?:topic_)?name\s*=\s*"([^"\n]+)"/g,
  ))
    finds.provides(
      topicName(match[1]!.replace(/\$\{[^{}]*\}/g, "\0")),
      file,
      lineAt(match.index),
      "Terraform",
    );
  for (const match of code.matchAll(
    /\bmodule\s+"[^"\n]+"\s*\{[^{}]*?\bsource\s*=\s*"([^"\n]+)"(?:[^{}]*?\bversion\s*=\s*"([^"\n]+)")?/g,
  )) {
    const [, source = "", given = ""] = match;
    if (/^\.{0,2}\//.test(source)) continue;
    const detail = /[?&]ref=([\w./-]+)/.exec(source)?.[1] ?? given;
    const line = lineAt(match.index);
    // `namespace/name/provider`, which registries publish from `terraform-provider-name`.
    const [, space, name, provider] =
      /^(?:[\w-]+\.[\w.-]+\/)?([\w-]+)\/([\w-]+)\/([\w-]+)$/.exec(source) ?? [];
    if (space && !/^(?:git::|github\.com|bitbucket\.org)/.test(source))
      finds.uses(projectName(`${space}/terraform-${provider}-${name}`), file, line, detail);
    else finds.uses(projectOf(source.replace(/^github\.com\//, "")), file, line, detail);
  }
}

/** Files that take something from other repositories: configuration, pipelines and scripts. */
const TAKES = /^(?:YAML|Settings|Make|Dockerfile|Shell|PowerShell|Batch|Groovy)$/;
/** What a repository says of its own page. One that began as a copy still names the original. */
const OWN_FILE =
  /(?:^|\/)(?:Chart\.ya?ml|mkdocs\.ya?ml|(?:pyproject|Cargo)\.toml|sonar[\w-]*\.properties|\.gitmodules)$/;
const OWN_PAGE =
  /(?:^|[^\w-])(?:home(?:page)?|repository|repo_url|documentation)["']?\s*[:=][^:=]*$/i;

/** `https://host/pay/limits.git`, `git@host:pay/limits.git`, `$CI_SERVER_URL/pay/limits`. */
const ADDRESS =
  /(?:(?:(?:https?|ssh|git):\/\/(?:[^\s"'`@/]+@)?|\bgit@)(\$\{?\w+\}?|[\w.-]+)|\$\{?CI_SERVER_URL\}?)(?::\d+)?[/:]([\w./~-]+)/g;

/** The project of an address: what ends in ".git", or what the known hosts have in its place. */
function projectAt(host: string, path: string) {
  // GitLab has everything that belongs to a project below `/-/`.
  const [, own] = /^(.+?)(?:\.git(?![\w-])|\/-(?:\/|$))/.exec(path) ?? [];
  if (own) return projectName(own);
  if (/^(?:www\.)?github\.com$|^raw\.githubusercontent\.com$/.test(host))
    return projectName(path.split("/").slice(0, 2).join("/"));
  return /gitlab|bitbucket|CI_SERVER/i.test(host) && !path.startsWith("api/")
    ? projectName(path)
    : undefined;
}

function readAddresses(file: SourceFile, documents: unknown[], finds: Finds) {
  const { code, lineAt } = file.source;
  if (/renovate[\w.-]*\.json5?$/.test(file.path)) {
    for (const { index, 1: name } of code.matchAll(
      /["'](?:github|gitlab|bitbucket|gitea|local)>([\w.-]+(?:\/[\w.-]+)+)/g,
    ))
      finds.uses(projectName(name!), file, lineAt(index), "Renovate");
    return;
  }
  if (/(?:^|\/)\.pre-commit-config\.ya?ml$/.test(file.path)) {
    for (const entry of list(record(documents[0]).repos)) {
      const { repo, rev } = record(entry);
      if (!text(repo).includes("/")) continue;
      const given = /^[0-9a-f]{40}$/.test(text(rev)) ? "" : text(rev);
      const detail = ["hooks", given].filter(Boolean).join(" ");
      finds.uses(projectOf(text(repo)), file, lineOf(file, text(repo)), detail);
    }
    return;
  }
  if (!TAKES.test(file.language.name) || OWN_FILE.test(file.path)) return;
  for (const { index, 1: host = "CI_SERVER", 2: path } of code.matchAll(ADDRESS))
    if (!OWN_PAGE.test(code.slice(code.lastIndexOf("\n", index) + 1, index)))
      finds.uses(projectAt(host, path!), file, lineAt(index), "by address");
}

export function readDeployment(file: SourceFile, documents: unknown[], finds: Finds) {
  const { path, language } = file;
  readAddresses(file, documents, finds);
  if (language.name === "Dockerfile") return readDockerfile(file, finds);
  if (language.name === "Terraform") return readTerraform(file, finds);
  if (/(?:^|\/)\.gitmodules$/.test(path)) {
    for (const match of file.text.matchAll(/^[ \t]*url[ \t]*=[ \t]*(\S+)/gm))
      finds.uses(projectOf(match[1]!), file, file.source.lineAt(match.index + 1), "submodule");
    return;
  }
  if (language.name === "YAML") {
    // `uses: owner/actions/.github/workflows/build.yml@v1` and the actions of others.
    if (/(?:^|\/)\.github\/|(?:^|\/)action\.ya?ml$/.test(path)) {
      for (const match of file.source.code.matchAll(
        /^[ \t]*(?:-[ \t]+)?uses:[ \t]*["']?([\w.-]+\/[\w.-]+)(?:\/[\w./-]+)?@([\w./-]+)/gm,
      ))
        finds.uses(
          projectName(match[1]!),
          file,
          file.source.lineAt(match.index + 1),
          ["workflow", /^[0-9a-f]{40}$/.test(match[2]!) ? "" : match[2]!.slice(0, 40)]
            .filter(Boolean)
            .join(" "),
        );
      return;
    }
    if (/(?:^|[/.])gitlab-ci|(?:^|\/)\.gitlab\/|(?:^|\/)ci\/|(?:^|\/)templates\//.test(path))
      for (const document of documents) readGitLabPipeline(file, document, finds);
    for (const document of documents) readManifest(file, document, finds);
    // Templates of charts are no YAML yet, and name what they run all the same.
    if (!documents.length)
      for (const match of file.source.code.matchAll(
        /^[ \t]*(?:-[ \t]+)?image:[ \t]*["']?([\w.:-]+\/[\w./:-]+)["']?[ \t]*$/gm,
      ))
        finds.uses(
          imageName(match[1]!),
          file,
          file.source.lineAt(match.index + 1),
          tagOf(match[1]!),
        );
  }
  // Packages that are taken from a Git address and not from a registry.
  if (
    /(?:^|\/)package\.json$|requirements[\w.-]*\.txt$|(?:^|\/)Gemfile$|pyproject\.toml$/.test(path)
  )
    for (const match of file.text.matchAll(
      /["'\s@](?:git\+)?((?:https?|ssh|git):\/\/[^\s"'#@]*?(?:@[^\s"'#]*?)?\.git)\b/g,
    ))
      if (
        !/"(?:url|repository|homepage|bugs)"\s*:\s*$/.test(
          file.text.slice(Math.max(0, match.index - 30), match.index),
        )
      )
        finds.uses(projectOf(match[1]!), file, file.source.lineAt(match.index), "from Git");
}
