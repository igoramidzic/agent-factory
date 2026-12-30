/** Gathers what the files of one repository provide and use, and settles names given elsewhere. */

import { startsOf, type SharedName } from "@af/codebase-index";
import { type SharedKind } from "@af/core";
import { type Language } from "./languages";
import { REFERENCE, textOf, type Source } from "./source";

export type Role = "provides" | "uses";

export interface SourceFile {
  path: string;
  text: string;
  language: Language;
  source: Source;
}

/** One name that a repository provides or uses. */
export interface Link {
  kind: SharedKind;
  key: string;
  name: string;
  role: Role;
  /** What is said about it there, such as the version of a package. */
  detail: string;
  /** The first files that say so. */
  places: { path: string; line: number }[];
  /** How many files say so. */
  files: number;
}

/** What is said of a name, of parts that can be missing. */
export const detailOf = (...parts: string[]) => parts.filter(Boolean).join(" ");

const PLACES = 5;
const DETAILS = 3;
/** Settings that refer to each other many times grow with every step. No name is as long as this. */
const LONGEST = 2000;
/** The most of one kind and role. A repository of thousands of definitions names no more than this. */
const MOST = 1500;

/** `app.kafka-topics.payment`, `APP_KAFKATOPICS_PAYMENT` and `App:KafkaTopics:Payment` are one. */
export const settingKey = (key: string) =>
  key
    .replace(/::?|__/g, ".")
    .replace(/[-_]/g, "")
    .toLowerCase();

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\..*$/, "");

export function createFinds() {
  const links = new Map<string, Link>();
  const counts = new Map<string, number>();
  /** Values by plain name, by `Class.NAME` and by `path#NAME`. */
  const constants = new Map<string, Set<string>>();
  const settings = new Map<string, string[]>();
  const waiting: (() => void)[] = [];

  function add(
    role: Role,
    name: SharedName | undefined,
    file: Pick<SourceFile, "path">,
    line: number,
    detail = "",
  ) {
    if (!name) return;
    const id = [role, name.kind, name.key].join(" ");
    let link = links.get(id);
    if (!link) {
      const group = role + name.kind;
      const count = counts.get(group) ?? 0;
      if (count >= MOST) return;
      counts.set(group, count + 1);
      link = { ...name, role, detail: "", places: [], files: 0 };
      links.set(id, link);
    }
    if (detail) {
      const details = link.detail ? link.detail.split(", ") : [];
      if (!details.includes(detail) && details.length < DETAILS)
        link.detail = [...details, detail].join(", ");
    }
    // The files come one after the other, so the last place tells whether this one is new.
    if (!file.path || link.places.at(-1)?.path === file.path) return;
    link.files++;
    if (link.places.length < PLACES) link.places.push({ path: file.path, line });
  }

  function remember(key: string, value: string) {
    const values = constants.get(key) ?? new Set();
    if (values.size < 3) values.add(value);
    constants.set(key, values);
  }

  /** The value of a constant, when the repository gives it only one. */
  function constant(name: string, path: string): string | undefined {
    const parts = name.split(/\.|::|\?\./);
    const last = parts.at(-1)!;
    const names = [`${path}#${last}`, parts.slice(-2).join("."), last];
    for (const key of names) {
      const values = constants.get(key);
      if (values?.size === 1) return [...values][0];
      if (values) return;
    }
    return;
  }

  const setting = (key: string) => settings.get(settingKey(key))?.[0];

  /** Fills in what the repository says elsewhere. What it does not say stays a reference. */
  function settle(text: string, path: string, depth = 0): string {
    if (depth > 4 || text.length > LONGEST) return text;
    const next = text
      .replace(REFERENCE, (whole, name: string) => (name && constant(name, path)) || whole)
      .replace(
        /[$#]\{\s*([\w.:-]+?)(?::([^{}]*))?\}/g,
        (whole, key: string, otherwise: string | undefined) => setting(key) ?? otherwise ?? whole,
      );
    return next === text ? text : settle(next, path, depth + 1);
  }

  /** A repository that uses its own packages, tables and paths only provides them. Of topics it is both ends. */
  function isOwn({ kind, key, role }: Link) {
    if (role === "provides" || kind === "topic") return false;
    const own = (part: string) => links.has(["provides", kind, part].join(" "));
    return kind === "endpoint" ? startsOf(key).some(own) : own(key);
  }

  return {
    provides: add.bind(undefined, "provides"),
    uses: add.bind(undefined, "uses"),
    add,
    /** Remembers a constant of the code by the name others call it. */
    constant(file: SourceFile, name: string, expression: string) {
      const value = textOf(expression);
      if (!value || value.length > 300) return;
      remember(`${file.path}#${name}`, value);
      remember(`${fileName(file.path)}.${name}`, value);
      remember(name, value);
    },
    /** Remembers a value of a configuration file. Those that hold everywhere come first. */
    setting(key: string, value: string, general: boolean) {
      if (value.length > 500) return;
      const known = settings.get(settingKey(key)) ?? [];
      if (general) known.unshift(value);
      else if (known.length < 3) known.push(value);
      settings.set(settingKey(key), known);
    },
    /** Hands on a text once all files are read, since any of them can hold what it refers to. */
    settled(file: SourceFile, text: string, use: (text: string) => void) {
      if (!/[\0{]/.test(text)) use(text);
      else waiting.push(() => use(settle(text, file.path)));
    },
    later(work: () => void) {
      waiting.push(work);
    },
    finish(): Link[] {
      for (const work of waiting) work();
      return [...links.values()].filter((link) => !isOwn(link));
    },
  };
}
export type Finds = ReturnType<typeof createFinds>;

/** `@Value("${limits.topic}") private String topic`: from here on `topic` is that setting. */
const INJECTED =
  /@(?:field:|param:)?(?:Value|ConfigProperty|Property)\s*\(\s*(?:(?:name|value)\s*=\s*)?("(?:[^"\\\n]|\\.){1,200}")[^()\n]{0,80}\)\s*(?:(?:private|protected|public|final|static|lateinit|internal|val|var)\s+)*(?:([a-z]\w*)\s*:\s*\w|[A-Z][\w.<>]*\s+([a-z]\w*))/g;
const CONSTANT =
  /(?<![\w$.@])([A-Za-z_]\w*)\s*(?::\s*[\w.<>?]+\s*)?([:=])\s*((?:[\w.]+\s*\+\s*){0,3}(?:"[^"\n]{1,200}"|'[^'\n]{1,200}'|`[^`\n]{1,200}`)(?:\s*\+\s*(?:[\w.]+|"[^"\n]{0,200}"|'[^'\n]{0,200}')){0,4})\s*(?=[;,)}\n]|$)/g;

/** Texts that the code gives a name, so that a path or topic made of them can be put together. */
export function readConstants(file: SourceFile, finds: Finds) {
  if (file.language.role !== "code") return;
  const { code } = file.source;
  for (const [whole, given, kotlin, java] of code.matchAll(INJECTED)) {
    // Quarkus and Micronaut name the setting without a placeholder.
    const key = /^@\w*:?(?:ConfigProperty|Property)/.test(whole) && !given!.includes("{");
    finds.constant(
      file,
      (kotlin ?? java)!,
      key ? given!.replace(/^"(.*)"$/, '"\\${$1}"') : given!.replace(/(?<!\\)\$\{/g, "\\${"),
    );
  }
  for (const match of code.matchAll(CONSTANT)) {
    const [, name, sign, expression] = match;
    if (!/^[A-Z][A-Z0-9_]+$/.test(name!)) {
      if (sign === ":") continue;
      const line = code.slice(code.lastIndexOf("\n", match.index) + 1, match.index);
      if (!/\b(?:const|final|readonly|val|static|let|var)\b/.test(line)) continue;
    }
    finds.constant(file, name!, expression!);
  }
}
