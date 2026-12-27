/** The types and functions that a file declares, with their lines. */

import { type Source } from "./source";

export interface Declaration {
  name: string;
  line: number;
}

/** How much one file can add. The first are usually what it is about. */
const MOST = 80;

const NAME = String.raw`([\p{L}_$][\p{L}\p{N}_$]*)`;
/** Not `Foo.class` or an annotation of that name. */
const ALONE = String.raw`(?<![.\p{L}\p{N}_$@\-])`;
const typed = (words: string) => new RegExp(`${ALONE}(?:${words})\\s+${NAME}`, "gu");

/** Words before a bracket that call or control something and declare nothing. */
const CONTROL = new Set(
  "if for while switch catch return new throw else do try await synchronized using lock foreach fixed typeof sizeof when super this function constructor in of and or not yield assert delete void with match case select where from".split(
    " ",
  ),
);

const cTypes = typed(
  "class|interface|@interface|enum(?!\\s+class)|record(?:\\s+(?:struct|class))?|struct|trait|object|protocol|extension|actor",
);
/** `public List<Limit> find(String id) {`, also without the modifiers, as in an interface. */
const cMethod = new RegExp(
  String.raw`^[ \t]*(?:(?:public|protected|private|internal|static|final|abstract|override|virtual|async|sealed|partial|synchronized|default|extern|unsafe|new|readonly)[ \t]+)*(?:<[^<>\n]{1,80}>[ \t]*)?[\w$.]+(?:<[^\n(){};=]{1,160}>)?(?:\[\])*\??[ \t]+${NAME}[ \t]*(?:<[^<>\n(){}]{1,80}>)?\((?=[^\n]*(?:[{),(]|\w)[ \t]*$|[^\n]*[{)]|[ \t]*$)`,
  "gmu",
);

const byLanguage: Record<string, RegExp[]> = {
  Java: [cTypes, cMethod],
  Apex: [cTypes, cMethod],
  "C#": [cTypes, cMethod],
  Kotlin: [
    cTypes,
    new RegExp(
      `${ALONE}fun\\s+(?:<[^<>\\n]{1,120}>\\s*)?(?:[\\w.<>?, ]{1,80}\\.)?${NAME}\\s*\\(`,
      "gu",
    ),
    new RegExp(`${ALONE}typealias\\s+${NAME}`, "gu"),
  ],
  Scala: [cTypes, new RegExp(`${ALONE}def\\s+${NAME}`, "gu")],
  Groovy: [cTypes, new RegExp(`${ALONE}def\\s+${NAME}\\s*\\(`, "gu")],
  TypeScript: [
    typed("class|interface|enum|namespace"),
    new RegExp(`${ALONE}type\\s+${NAME}\\s*(?:<[^=\\n]{1,120}>)?\\s*=`, "gu"),
    new RegExp(`${ALONE}function\\s*\\*?\\s*${NAME}`, "gu"),
    // Of functions in constants only those of the module: the others are details of one.
    new RegExp(
      `^(?:export\\s+(?:default\\s+)?)?(?:const|let|var)\\s+${NAME}\\s*(?::[^=\\n]{1,200})?=\\s*(?:async\\s*)?(?:function\\b|(?=[(<\\p{L}_$][^]{0,600}?=>)(?:[(<]|[\\p{L}\\w$]+\\s*=>))`,
      "gmu",
    ),
    new RegExp(
      `^[ \\t]+(?:(?:public|private|protected|static|async|get|set|override|abstract)\\s+)*${NAME}\\s*(?:<[^\\n(]{1,80}>)?\\([^\\n;]{0,300}\\)\\s*(?::[^\\n;]{1,160})?(?<!=>\\s*)\\{[ \\t]*$`,
      "gmu",
    ),
  ],
  Python: [
    new RegExp(`^[ \\t]*class\\s+${NAME}`, "gmu"),
    new RegExp(`^[ \\t]*(?:async\\s+)?def\\s+${NAME}`, "gmu"),
  ],
  Go: [
    new RegExp(`^type\\s+${NAME}`, "gmu"),
    new RegExp(`^func\\s+(?:\\([^)\\n]{1,120}\\)\\s*)?${NAME}`, "gmu"),
  ],
  Ruby: [
    new RegExp(`^[ \\t]*(?:class|module)[ \\t]+(?:\\w+::)*${NAME}`, "gmu"),
    /^[ \t]*def[ \t]+(?:self\.)?([\p{L}_][\p{L}\p{N}_]*[?!]?)/gmu,
  ],
  Rust: [typed("struct|enum|trait|type|mod|union"), new RegExp(`${ALONE}fn\\s+${NAME}`, "gu")],
  PHP: [cTypes, new RegExp(`${ALONE}function\\s+${NAME}`, "gu")],
  Swift: [cTypes, new RegExp(`${ALONE}func\\s+${NAME}`, "gu")],
  "C++": [typed("class|struct|enum(?:\\s+class)?|union|namespace"), cMethod],
  Protobuf: [typed("message|service|rpc|enum")],
  GraphQL: [typed("type|input|interface|enum|union|scalar")],
  SQL: [
    /\bcreate\s+(?:or\s+replace\s+)?(?:editionable\s+)?(?:global\s+temporary\s+)?(?:table|view|materialized\s+view|procedure|function|package(?:\s+body)?|trigger|type)\s+(?:if\s+not\s+exists\s+)?(?:["`[\w$]+\.)*["`[]?([A-Za-z_][\w$]*)/gi,
  ],
  COBOL: [/^.{0,7}[ \t]*program-id\.[ \t]*([\w-]+)/gim],
  Terraform: [],
};
byLanguage.JavaScript =
  byLanguage.Vue =
  byLanguage.Svelte =
  byLanguage.Dart =
    byLanguage.TypeScript!;

export function declarationsOf(language: string, source: Source): Declaration[] {
  const found = new Map<string, Declaration & { at: number }>();
  for (const pattern of byLanguage[language] ?? [])
    for (const match of source.bare.matchAll(pattern)) {
      const name = match[1]!;
      if (name.length < 2 || name.length > 100 || CONTROL.has(name) || found.has(name)) continue;
      // A call that fills a line looks like a method without modifiers.
      const before = /^[ \t]*([\w$.]+)/.exec(match[0])?.[1];
      if (before && !/^(?:function|void)$/.test(before) && CONTROL.has(before)) continue;
      const at = match.index + match[0].lastIndexOf(name);
      found.set(name, { name, line: source.lineAt(at), at });
    }
  return [...found.values()]
    .sort((a, b) => a.at - b.at)
    .slice(0, MOST)
    .map(({ name, line }) => ({ name, line }));
}
