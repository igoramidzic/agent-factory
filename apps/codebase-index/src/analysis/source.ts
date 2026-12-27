/**
 * Reads source text just far enough to tell code, comments and strings apart. What the index
 * holds are names, and those stand in declarations, annotations and strings. That needs no
 * grammar per language, and it also works on files that do not compile.
 */

/** A string of the source, without its quotes. */
export interface Literal {
  /** Where its text starts. */
  at: number;
  text: string;
}

export interface Source {
  /** Comments are blank. Every character keeps its place. */
  code: string;
  /** What is in strings is blank as well. */
  bare: string;
  strings: Literal[];
  comments: string[];
  /** The line of a place in the text, counted from 1. */
  lineAt: (index: number) => number;
}

const DOUBLE = String.raw`"(?:[^"\\\n]|\\.)*"`;
const SINGLE = String.raw`'(?:[^'\\\n]|\\.)*'`;
const BACKTICK = "`(?:[^`\\\\]|\\\\[^])*`";
// What is never closed goes on to the end. Looking for that end again and again would take long.
const TRIPLE = String.raw`"""[^]*?(?:"""|$)`;
const SLASHES = String.raw`(?<comment>\/\/[^\n]*|\/\*[^]*?(?:\*\/|$))`;
const HASH = String.raw`(?<comment>(?<![^\s])#[^\n]*)`;

/** How a family of languages writes comments and strings. The first that fits at a place counts. */
const FAMILIES = {
  curly: [SLASHES, TRIPLE, DOUBLE, SINGLE, BACKTICK],
  // A quote alone is a lifetime.
  rust: [SLASHES, DOUBLE],
  csharp: [
    SLASHES,
    String.raw`\$*"""[^]*?(?:"""|$)`,
    String.raw`(?:@\$?|\$@)"(?:[^"]|"")*"`,
    DOUBLE,
    SINGLE,
  ],
  python: [HASH, TRIPLE, "'''[^]*?(?:'''|$)", DOUBLE, SINGLE],
  hash: [HASH, DOUBLE, SINGLE],
  sql: [String.raw`(?<comment>--[^\n]*|\/\*[^]*?(?:\*\/|$))`, "'(?:[^']|'')*'", DOUBLE, BACKTICK],
  markup: ["(?<comment><!--[^]*?(?:-->|$))", DOUBLE, SINGLE],
  none: [],
} as const;
export type Family = keyof typeof FAMILIES;

const patterns = Object.fromEntries(
  Object.entries(FAMILIES).map(([family, tokens]) => [
    family,
    tokens.length ? new RegExp(tokens.join("|"), "g") : undefined,
  ]),
) as Record<Family, RegExp | undefined>;

const blank = (text: string) => text.replace(/[^\n]/g, " ");

/** Finds the line of a place by halving. */
export function lines(text: string) {
  const starts = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  return (index: number) => {
    let low = 0;
    let high = starts.length;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (starts[middle]! <= index) low = middle;
      else high = middle;
    }
    return low + 1;
  };
}

export function readSource(text: string, family: Family): Source {
  const pattern = patterns[family];
  const code: string[] = [];
  const bare: string[] = [];
  const strings: Literal[] = [];
  const comments: string[] = [];
  let last = 0;
  if (pattern)
    for (const match of text.matchAll(pattern)) {
      const [token] = match;
      const between = text.slice(last, match.index);
      code.push(between);
      bare.push(between);
      last = match.index + token.length;
      if (match.groups?.comment !== undefined) {
        comments.push(token);
        const nothing = blank(token);
        code.push(nothing);
        bare.push(nothing);
        continue;
      }
      const quote = /^[@$]*(?:"""|'''|["'`])/.exec(token)![0];
      const end = quote.replace(/^[@$]+/, "");
      const inside = token.slice(quote.length, -end.length);
      code.push(token);
      bare.push(quote, blank(inside), end);
      strings.push({ at: match.index + quote.length, text: inside });
    }
  const rest = text.slice(last);
  code.push(rest);
  bare.push(rest);
  let lineAt: ((index: number) => number) | undefined;
  return {
    code: code.join(""),
    bare: bare.join(""),
    strings,
    comments,
    lineAt: (index) => (lineAt ??= lines(text))(index),
  };
}

const CLOSES: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const TOKEN = new RegExp([TRIPLE, DOUBLE, SINGLE, BACKTICK, "[()[\\]{},]"].join("|"), "g");
/** Longer ones are not what is looked for, and a bracket that never closes must not cost much. */
const LONGEST_ARGUMENTS = 4000;

/** What stands between a bracket and the one that closes it, split at its commas. */
export function argumentsAt(
  code: string,
  open: number,
): { end: number; list: string[] } | undefined {
  if (!CLOSES[code[open] ?? ""]) return;
  const text = code.slice(open, open + LONGEST_ARGUMENTS);
  const waiting: string[] = [];
  const list: string[] = [];
  let start = 1;
  for (const { 0: token, index } of text.matchAll(TOKEN)) {
    if (CLOSES[token]) waiting.push(CLOSES[token]);
    else if (token === waiting.at(-1)) {
      waiting.pop();
      if (waiting.length) continue;
      const last = text.slice(start, index);
      if (last.trim() || list.length) list.push(last);
      return { end: open + index + 1, list: list.map((part) => part.trim()).filter(Boolean) };
    } else if (token === "," && waiting.length === 1) {
      list.push(text.slice(start, index));
      start = index + 1;
    }
  }
  return;
}

/** Stands for a part of a text that the source gives by name, such as a constant. */
export const reference = (name: string) => `\0${name}\0`;
export const REFERENCE = /\0([^\0]*)\0/g;

const EXPRESSION =
  /\$*"""([^]*?)"""|[@$]*"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\[^])*)`|([A-Za-z_$][\w$]*(?:(?:\.|::|\?\.)[A-Za-z_$][\w$]*)*)(?:\s*(?:<[\w.?]+>)?[([]\s*(["'])([\w.:/-]{2,120})\6\s*(?:,[^()[\]]*)?[)\]]|(\s*\())?|(\+)|([^\s])/g;
/** What a template fills in: "${id}" or "$id" of Kotlin. Behind a backslash it is plain text. */
const FILLED = /(\\)?\$\{([^{}]*)\}|\$([A-Za-z_]\w*)/g;
/** Calls that look up a setting by its key, as in `env.getProperty("limits.topic")`. */
const LOOKUP =
  /(?:^|\.)(?:get(?:Required)?Property|getString|getenv|get_?env|GetEnvironmentVariable|GetValue|getOrThrow|environ(?:\.get)?|property|get|required?)$|config(?:uration)?$|\benv(?:iron(?:ment)?)?$/i;
const SETTINGS = /config|env|propert|settings/i;

/**
 * The text that an expression makes, as far as the source shows it: literals joined, with a
 * reference for each constant or variable. Undefined when it is something else.
 */
export function textOf(expression: string): string | undefined {
  let text = "";
  let parts = 0;
  for (const match of expression.matchAll(EXPRESSION)) {
    const [, triple, double, single, template, name, , key, call, plus] = match;
    const literal = triple ?? double ?? single ?? template;
    if (literal !== undefined) {
      text += literal.replace(
        FILLED,
        (whole, escaped: string | undefined, inside: string | undefined, plain: string) => {
          if (escaped) return "${" + inside + "}";
          const filled = inside ?? plain;
          // A placeholder of a configuration file keeps its form, to be looked up there.
          return /^[\w$]+$/.test(filled) ? reference(filled) : whole;
        },
      );
      parts++;
    } else if (name !== undefined) {
      const variable = /^(?:process|import\.meta)\.env\.(\w+)$/.exec(name)?.[1];
      if (variable) text += "${" + variable + "}";
      else if (key && LOOKUP.test(name) && SETTINGS.test(name + key)) text += "${" + key + "}";
      else if (
        key ??
        (call && !/^(?:String\.format|format|nameof|arrayOf|listOf|List\.of)$/.test(name))
      )
        text += reference("");
      else text += reference(name);
      parts++;
    } else if (!plus) return parts ? text : undefined;
  }
  return parts ? text : undefined;
}

/** The texts of an annotation's or a call's argument, which can be one or a list of them. */
export function textsOf(argument: string): string[] {
  const plain = argument.trim();
  const open = /^(?:new\s*(?:\w+\s*)?|arrayOf|listOf|List\.of|setOf|Set\.of)?\s*(?=[[({])/.exec(
    plain,
  );
  const list = open && argumentsAt(plain, open[0].length);
  const texts = (list?.list ?? [plain]).map(textOf);
  return texts.filter((text): text is string => !!text);
}

/** The named and unnamed arguments of an annotation, an attribute or a decorator. */
export function readArguments(list: string[]) {
  const named = new Map<string, string>();
  const plain: string[] = [];
  for (const argument of list) {
    const [whole, name] = /^([A-Za-z_]\w*)\s*(?:=(?![=>])|:(?!:))\s*/.exec(argument) ?? [];
    if (name) named.set(name, argument.slice(whole!.length));
    else plain.push(argument);
  }
  return { named, plain };
}
