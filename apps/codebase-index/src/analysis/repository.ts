/** Reads one repository, file by file, into what the index holds about it. */

import { safePath, sensitive } from "@af/core";
import { imageName, KEYWORDS, ownService, projectName, wordsOf } from "@af/codebase-index";
import { catalogFacts, excerptOf, isCatalog, isOwners, isReadme, ownersOf } from "./about";
import { declarationsOf, type Declaration } from "./declarations";
import { readDeployment } from "./deployment";
import { readDefinition, readEndpoints } from "./endpoints";
import { createFinds, readConstants, type Link, type SourceFile } from "./finds";
import { isTest, languageOf, type Language } from "./languages";
import { frameworksOf } from "./frameworks";
import { manifestReader } from "./manifests";
import { readSettings, useSettings } from "./settings-files";
import { readSource } from "./source";
import { readTables } from "./tables";
import { readTopics } from "./topics";

/** Counts up when the analysis finds more or other things, so that every repository is read again. */
export const ANALYSIS_VERSION = 2;

/** Larger files are data, generated or copied. Only their names are kept. */
export const MOST_BYTES = 200 * 1024;
/** What one repository can add. The files most likely to be asked for come first. */
const MOST_FILES = 10_000;
const MOST_FILE_WORDS = { code: 1200, config: 400, docs: 800, markup: 150, data: 0 };
/** Nobody writes lines like these. With one near its start, a whole file is data or generated. */
const LONGEST_LINE = 5000;
const isLong = (line: string) => line.length > LONGEST_LINE;

export interface IndexedFile {
  path: string;
  /** The types and functions that it declares. */
  names: string[];
  lines: number[];
  /** How much it counts that something is found in it. */
  weight: number;
  /** The words of its text. */
  words: string[];
}

export interface Facts {
  /** The start of its readme. */
  readme: string;
  owners: string[];
  /** By how much of the code is in each, the most first. */
  languages: string[];
  frameworks: string[];
  /** How many files it has, tests and pictures included. */
  files: number;
  description?: string;
  owner?: string;
  system?: string;
  lifecycle?: string;
}

export interface Analysis {
  files: IndexedFile[];
  links: Link[];
  facts: Facts;
}

const ORDER: Language["role"][] = ["code", "config", "docs", "markup", "data"];
const rankOf = (path: string, language: Language | undefined) =>
  (language ? ORDER.indexOf(language.role) : ORDER.length) + (isTest(path) ? ORDER.length : 0);

/** Code says what a repository does. A page repeats it, and a test only imitates it. */
const WEIGHTS = { code: 1, config: 0.8, docs: 1, markup: 0.6, data: 0.4 };
const weightOf = (path: string, language: Language | undefined) =>
  WEIGHTS[language?.role ?? "data"] * (isTest(path) ? 0.5 : 1);

/** The paths worth keeping of all that a repository has, the most telling first. */
export function choosePaths(paths: string[]) {
  return paths
    .filter(
      (path) => safePath(path) && !/(?:^|\/)(?:node_modules|bower_components|\.yarn)\//.test(path),
    )
    .map((path) => ({ path, rank: rankOf(path, languageOf(path)) }))
    .sort((a, b) => a.rank - b.rank || a.path.split("/").length - b.path.split("/").length)
    .slice(0, MOST_FILES)
    .map(({ path }) => path);
}

/** Whether there is more to a file than its name. */
export const isRead = (path: string) => {
  const language = languageOf(path);
  return !!language && language.role !== "data";
};

/** Further down, it is a picture or a certificate in a file. The patterns would take minutes for it. */
const withoutLongLines = (text: string) =>
  text
    .split("\n")
    .map((line) => (isLong(line) ? "" : line))
    .join("\n");

/** Lines that could hold a credential add no words. */
const withoutSecrets = (text: string) =>
  sensitive.test(text)
    ? text
        .split("\n")
        .filter((line) => !sensitive.test(line))
        .join("\n")
    : text;

/** The strings and comments of code. A string is a credential by what it is given to. */
function plainText({ text, source }: SourceFile) {
  const secret = new Set<number>();
  if (sensitive.test(text))
    for (const [index, line] of text.split("\n").entries())
      if (sensitive.test(line)) secret.add(index + 1);
  const strings = source.strings.filter(({ at }) => !secret.size || !secret.has(source.lineAt(at)));
  return [...source.comments, ...strings.map((entry) => entry.text)].join("\n");
}

export function createAnalysis(slug: string) {
  const finds = createFinds();
  const files: IndexedFile[] = [];
  const sizes = new Map<string, number>();
  const facts: Facts = { readme: "", owners: [], languages: [], frameworks: [], files: 0 };

  // It answers to its own name, and its images are called like it.
  const name = slug.slice(slug.lastIndexOf("/") + 1);
  const manifests = manifestReader(finds, name);
  const own = { path: "" };
  finds.provides(projectName(slug), own, 0);
  finds.provides(ownService(name), own, 0);
  finds.provides(imageName(slug), own, 0);

  function read(path: string, language: Language, text: string): IndexedFile {
    const source = readSource(text, language.family);
    const file: SourceFile = { path, text, language, source };
    const test = isTest(path);
    const names: Declaration[] =
      language.role === "code" ? declarationsOf(language.name, source) : [];
    if (language.role === "code" && !test)
      sizes.set(language.name, (sizes.get(language.name) ?? 0) + text.length);

    if (isReadme(path) && (!facts.readme || !path.includes("/"))) facts.readme = excerptOf(text);
    if (isOwners(path)) facts.owners = ownersOf(text);

    const { settings, documents } =
      language.role === "config" && !test ? readSettings(file) : { settings: [], documents: [] };
    if (isCatalog(path)) Object.assign(facts, catalogFacts(documents));
    if (!test) {
      manifests.read(file, documents);
      readConstants(file, finds);
      const defined = documents.some((document) => readDefinition(file, document, finds));
      if (!defined) useSettings(file, settings, finds);
      readDeployment(file, documents, finds);
      readEndpoints(file, finds);
      readTopics(file, finds);
      readTables(file, finds);
    }

    const words = new Set<string>();
    if (!test) {
      const most = MOST_FILE_WORDS[language.role];
      if (language.role === "code") {
        wordsOf(withoutSecrets(source.bare), words, { most, except: KEYWORDS });
        wordsOf(withoutSecrets(plainText(file)), words, { most });
      } else wordsOf(withoutSecrets(text), words, { most });
    }
    return {
      path,
      names: names.map((entry) => entry.name),
      lines: names.map((entry) => entry.line),
      weight: weightOf(path, language),
      words: [...words],
    };
  }

  return {
    /** Adds a file. Without a text it is known by its path only. */
    add(path: string, text?: string) {
      const language = languageOf(path);
      const readable =
        text !== undefined &&
        language &&
        !text.includes("\0") &&
        !text.split("\n", 200).some(isLong);
      const file = readable
        ? read(path, language, withoutLongLines(text.replace(/\r\n?/g, "\n")))
        : { path, names: [], lines: [], weight: weightOf(path, language), words: [] };
      files.push(file);
    },
    /** `total` is how many files the repository has, with those that were left out. */
    finish(total = files.length): Analysis {
      const links = finds.finish();
      facts.files = total;
      const most = Math.max(...sizes.values(), 1);
      facts.languages = [...sizes]
        .sort((a, b) => b[1] - a[1])
        .filter(([, size]) => size > most / 20)
        .slice(0, 6)
        .map(([language]) => language);
      facts.frameworks = frameworksOf(links);
      return { files, links, facts };
    },
  };
}
