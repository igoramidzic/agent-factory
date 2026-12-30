/** Which language a file is in, by its name, and what can be read from it. */

import { type Family } from "./source";

/**
 * `code` is counted as the repository's own. `config` holds settings, `docs` are for people,
 * `markup` is what a page looks like, and of `data` only the name counts.
 */
type Role = "code" | "config" | "docs" | "markup" | "data";

export interface Language {
  name: string;
  role: Role;
  family: Family;
}

const language = (name: string, role: Role, family: Family): Language => ({ name, role, family });

const java = language("Java", "code", "curly");
const kotlin = language("Kotlin", "code", "curly");
const groovy = language("Groovy", "code", "curly");
const csharp = language("C#", "code", "csharp");
const typescript = language("TypeScript", "code", "curly");
const javascript = language("JavaScript", "code", "curly");
const python = language("Python", "code", "python");
const ruby = language("Ruby", "code", "hash");
const cpp = language("C++", "code", "curly");
const shell = language("Shell", "code", "hash");
const cobol = language("COBOL", "code", "none");
const sql = language("SQL", "code", "sql");
const terraform = language("Terraform", "code", "hash");
const yaml = language("YAML", "config", "hash");
const json = language("JSON", "config", "none");
const xml = language("XML", "config", "markup");
const settings = language("Settings", "config", "hash");
const docs = language("Docs", "docs", "none");
const template = language("Template", "markup", "markup");
const styles = language("Styles", "data", "none");

const byExtension: Record<string, Language> = {
  java,
  kt: kotlin,
  kts: kotlin,
  scala: language("Scala", "code", "curly"),
  sbt: language("Scala", "code", "curly"),
  groovy,
  gradle: groovy,
  cs: csharp,
  fs: language("F#", "code", "curly"),
  vb: language("Visual Basic", "code", "none"),
  ts: typescript,
  tsx: typescript,
  mts: typescript,
  cts: typescript,
  js: javascript,
  jsx: javascript,
  mjs: javascript,
  cjs: javascript,
  vue: language("Vue", "code", "curly"),
  svelte: language("Svelte", "code", "curly"),
  py: python,
  go: language("Go", "code", "curly"),
  rb: ruby,
  rake: ruby,
  gemspec: ruby,
  rs: language("Rust", "code", "rust"),
  php: language("PHP", "code", "curly"),
  swift: language("Swift", "code", "curly"),
  m: language("Objective-C", "code", "curly"),
  dart: language("Dart", "code", "curly"),
  c: cpp,
  h: cpp,
  cc: cpp,
  cpp,
  hpp: cpp,
  cls: language("Apex", "code", "curly"),
  trigger: language("Apex", "code", "curly"),
  r: language("R", "code", "hash"),
  pl: language("Perl", "code", "hash"),
  pm: language("Perl", "code", "hash"),
  ex: language("Elixir", "code", "hash"),
  exs: language("Elixir", "code", "hash"),
  clj: language("Clojure", "code", "none"),
  sh: shell,
  bash: shell,
  zsh: shell,
  ps1: language("PowerShell", "code", "hash"),
  psm1: language("PowerShell", "code", "hash"),
  bat: language("Batch", "code", "none"),
  cmd: language("Batch", "code", "none"),
  cbl: cobol,
  cob: cobol,
  cpy: cobol,
  jcl: language("JCL", "code", "none"),
  pli: language("PL/I", "code", "curly"),
  sql,
  ddl: sql,
  pks: sql,
  pkb: sql,
  prc: sql,
  tf: terraform,
  hcl: terraform,
  tfvars: terraform,
  graphql: language("GraphQL", "code", "hash"),
  gql: language("GraphQL", "code", "hash"),
  proto: language("Protobuf", "code", "curly"),
  yml: yaml,
  yaml,
  json,
  json5: json,
  xml,
  config: xml,
  xsd: xml,
  wsdl: xml,
  xslt: xml,
  csproj: xml,
  fsproj: xml,
  vbproj: xml,
  props: xml,
  targets: xml,
  resx: xml,
  properties: settings,
  toml: settings,
  ini: settings,
  cfg: settings,
  conf: settings,
  tpl: yaml,
  md: docs,
  mdx: docs,
  adoc: docs,
  asciidoc: docs,
  rst: docs,
  txt: docs,
  feature: docs,
  html: template,
  htm: template,
  cshtml: template,
  razor: template,
  jsp: template,
  erb: template,
  haml: template,
  slim: template,
  njk: template,
  hbs: template,
  ejs: template,
  ftl: template,
  jinja: template,
  j2: template,
  css: styles,
  scss: styles,
  sass: styles,
  less: styles,
};

const byName: [RegExp, Language][] = [
  [
    /^(?:[\w.-]+\.)?(?:dockerfile|containerfile)(?:[.-](?!md$)[\w-]+)?$/i,
    language("Dockerfile", "config", "hash"),
  ],
  [/^jenkinsfile/i, groovy],
  [/^(?:gem|pod|brew|rake)file$/i, ruby],
  [/^[\w-]*requirements[\w.-]*\.in$/i, docs],
  [/^(?:make|proc)file$/i, language("Make", "config", "hash")],
  [
    /^(?:codeowners|go\.mod|pipfile|\.(?:gitmodules|nvmrc|(?:java|node|python|ruby|go)-version|tool-versions|sdkmanrc))$/i,
    settings,
  ],
  [/^(?:readme|changelog|contributing|architecture)$/i, docs],
];

/** Nothing in these is written by hand, or they only repeat what another file says. */
const NOT_READ =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|[\w.-]*[.-]lock(?:\.[a-z]+|file)?|go\.sum|gradlew(?:\.bat)?|mvnw(?:\.cmd)?|licen[cs]e(?:\.\w+)?)$|\.(?:min|bundle|chunk|generated|designer|g)\.\w+$|(?:^|\/)(?:node_modules|bower_components|vendor|third_party|dist|\.yarn|\.terraform|__snapshots__|wwwroot\/lib)\//i;

/** Undefined for files that say nothing by their text: pictures, archives, locks and the like. */
export function languageOf(path: string): Language | undefined {
  if (NOT_READ.test(path)) return;
  const file = path.slice(path.lastIndexOf("/") + 1);
  const special = byName.find(([name]) => name.test(file))?.[1];
  if (special) return special;
  const dot = file.lastIndexOf(".");
  return dot < 0 ? undefined : byExtension[file.slice(dot + 1).toLowerCase()];
}

const TESTS =
  /(?:^|\/)(?:src\/)?(?:tests?|specs?|__tests__|__mocks__|mocks?|fixtures?|testing|e2e|cypress|playwright|(?:integration|functional|smoke|component|acceptance|contract|performance|load|unit)[_-]?tests?|testfixtures|wiremock|stubs?|testdata|test-data|examples?|samples?|(?:mock|stub|fake)[_-][\w-]+|[\w-]+[_-](?:mocks?|stubs?|fakes?|tests?))(?:\/|$)|(?:^|\/)src\/(?:test(?!imon)\w*|\w*(?<!la|con|pro)[Tt]ests?(?![a-z])\w*)\/|[._-](?:tests?|spec|mock|stub|fake|stories)\.\w+$|(?:Tests?|Spec|Mock|Stub|Fixture)\.\w+$|[a-z][^/.]*IT\.(?:java|kt|groovy|scala)$|(?:^|\/)test_[^/]*$|\.(?:Unit|Integration|Acceptance|Functional)?Tests?(?:\/|\.)/;

/** `openapi-spec.yaml`, `specs/limits.yaml`: what an interface is like, and not a test of it. */
const SPECIFICATION = /(?:^|\/)specs?\/[^/]*\.(?:ya?ml|json)$|(?:[._-]s|S)pec\.(?:ya?ml|json)$/;

/** Tests name what they imitate, so what only they mention says nothing about the repository. */
export const isTest = (path: string) =>
  TESTS.test(SPECIFICATION.test(path) ? path.replace(/specs?(?=\/|\.\w+$)/gi, "") : path);
