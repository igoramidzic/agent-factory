/** Configuration files as a flat list of settings, and what these say about other services. */

import { imageName, serviceName, topicName } from "@af/codebase-index";
import { isAlias, isMap, isScalar, isSeq, parseAllDocuments, type Node } from "yaml";
import { type Finds, type SourceFile } from "./finds";
import { readUrls } from "./endpoints";

export interface Setting {
  /** Its keys from the top, joined with dots. */
  key: string;
  value: string;
  line: number;
}

/** The entries of what may be a map, and none of anything else. */
export const record = (value: unknown) =>
  (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<
    string,
    unknown
  >;

const MOST = 4000;
/** Large ones hold data. Definitions of interfaces are read apart. */
const LONGEST = 200_000;

function readYaml(file: SourceFile): { settings: Setting[]; documents: unknown[] } {
  const settings: Setting[] = [];
  const documents: unknown[] = [];
  for (const document of parseAllDocuments(file.text, { logLevel: "silent", strict: false })) {
    // A template with braces is no YAML until it is filled in.
    if (document.errors.length) continue;
    const walk = (node: Node | null | undefined, keys: string[]) => {
      if (settings.length >= MOST || keys.length > 20 || !node || isAlias(node)) return;
      if (isMap(node))
        for (const { key, value } of node.items)
          walk(value as Node | null, [...keys, isScalar(key) ? String(key.value) : ""]);
      else if (isSeq(node))
        for (const [index, item] of node.items.entries())
          walk(item as Node, [...keys, String(index)]);
      else if (isScalar<string | number | boolean | null>(node) && node.value !== null)
        settings.push({
          key: keys.join("."),
          value: String(node.value),
          line: file.source.lineAt(node.range?.[0] ?? 0),
        });
    };
    walk(document.contents, []);
    try {
      documents.push(document.toJS());
    } catch {
      // Its aliases go in circles or multiply. The settings above are read without them.
    }
  }
  // Variables of a container are a list of `name` and `value`.
  const names = new Map(
    settings
      .filter(({ key }) => /\.name$/.test(key))
      .map((entry) => [entry.key.slice(0, -5), entry.value]),
  );
  for (const { key, value, line } of [...settings]) {
    const name = /\.value$/.test(key) && names.get(key.slice(0, -6));
    if (name) settings.push({ key: name, value, line });
  }
  return { settings, documents };
}

/** `key=value` and `key: value` lines, below the `[section]` they are in. */
function readLines({ text }: SourceFile): Setting[] {
  const settings: Setting[] = [];
  let section = "";
  for (const [index, line] of text.split("\n").entries()) {
    const heading = /^\s*\[+([\w."-]+)\]+\s*$/.exec(line)?.[1];
    if (heading) section = heading.replaceAll('"', "") + ".";
    const [, key, value] = /^\s*([\w.\-[\]]+)\s*[=:]\s*(.*?)\s*$/.exec(line) ?? [];
    if (key && value && settings.length < MOST)
      settings.push({
        key: section + key,
        value: value.replace(/^(["'])(.*)\1.*$/, "$2"),
        line: index + 1,
      });
  }
  return settings;
}

/** `<add key="x" value="y"/>` of .NET. */
const readAppSettings = ({ text, source }: SourceFile): Setting[] =>
  [...text.matchAll(/<add\s+(?:key|name)="([^"]+)"\s+(?:value|connectionString)="([^"]*)"/g)].map(
    ({ 1: key, 2: value, index }) => ({ key: key!, value: value!, line: source.lineAt(index) }),
  );

export function readSettings(file: SourceFile): { settings: Setting[]; documents: unknown[] } {
  const { language, text } = file;
  if (text.length > LONGEST) return { settings: [], documents: [] };
  if (language.name === "YAML" || language.name === "JSON") return readYaml(file);
  if (language.name === "Settings") return { settings: readLines(file), documents: [] };
  if (language.name === "XML") return { settings: readAppSettings(file), documents: [] };
  return { settings: [], documents: [] };
}

/** One of an environment only: `application-prod.yml`, `appsettings.Development.json`. */
const FOR_ONE_ENVIRONMENT =
  /[-.](?:dev\w*|local|test|qa|uat|sit|stag\w*|pre\w*|prod\w*|demo|aat|perf\w*)\b[^/]*$/i;
/** What builds and deploys a repository. A queue or subscription there is one of the platform. */
const PIPELINE = /^\.(?:github|gitlab|circleci)\/|(?:^|\/)(?:\.gitlab-ci|azure-pipelines)[^/]*$/;
/** Settings about where something is, whose value can be a host without `https://`. */
const ADDRESS = /(?:^|[._-])(?:\w*(?:host|hostname|url|uri|baseurl|endpoint|address|server))$/i;
const HOST =
  /^(?=[^_A-Z]*$)[a-z][a-z0-9-]*(?:-[a-z0-9]+|(?:\.[a-z0-9-]+)+|(?=:))(?:\.[a-z0-9-]+)*(?::\d+)?$/;
const TOPIC =
  /(?:topic|queue|exchange|destination|subscription)s?(?:\.\d+|[._-]?names?|\.[\w-]+)?$/i;
const NOT_TOPIC =
  /(?:enabled|size|count|timeout|type|partitions|replicas|concurrency|retries|prefix|group|class|format|version|interval|limit|max\w*|min\w*|ms|description|title|label|arn|policy|role|region|account)$/i;

/** What the settings of a repository say it runs as, and what it talks to. */
export function useSettings(file: SourceFile, settings: Setting[], finds: Finds) {
  const general = !FOR_ONE_ENVIRONMENT.test(file.path);
  const builds = PIPELINE.test(file.path);
  // The manifest of a topic says how that one is called, and listens on none.
  const makes = settings.some(({ key, value }) => key === "kind" && /(?:Topic|Queue)$/.test(value));
  for (const { key, value, line } of settings) {
    finds.setting(key, value, general);
    if (
      /^(?:spring\.application\.name|quarkus\.application\.name|micronaut\.application\.name)$/.test(
        key,
      )
    )
      finds.settled(file, value, (name) =>
        finds.provides(serviceName(name), file, line, "application name"),
      );
    if (!value || value.length > 1000) continue;
    if (/:\/\//.test(value)) readUrls(file, value, line, finds);
    else if (
      ADDRESS.test(key) &&
      HOST.test(value) &&
      !/-(?:url|uri|host|hostname|address|endpoint|name|key)$/.test(value)
    )
      finds.uses(serviceName(value), file, line, value);
    const names = TOPIC.test(key) && !NOT_TOPIC.test(key) && !(makes && key.startsWith("spec."));
    if (!builds && names && !/[\s,]/.test(value))
      finds.settled(file, value, (name) => finds.uses(topicName(name), file, line));
    if (/(?:^|\.)image$/i.test(key) && /[/:]/.test(value))
      finds.uses(imageName(value), file, line, tagOf(value));
    if (/(?:^|\.)image\.repository$/i.test(key)) finds.uses(imageName(value), file, line);
  }
}

export const tagOf = (image: string) => {
  const tag = /:([\w.-]+)(?:@.*)?$/.exec(image)?.[1];
  return tag && !/^\d{2,5}\//.test(tag) ? tag : "";
};
