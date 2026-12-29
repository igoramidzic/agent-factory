/** Database tables, views and procedures: who makes them, and whose code reads or writes them. */

import { tableName } from "@af/codebase-index";
import { type Finds, type SourceFile } from "./finds";
import { argumentsAt, readArguments, textOf } from "./source";

const NAME = String.raw`((?:["${"`"}[]?[A-Za-z_][\w$#]*["${"`"}\]]?\.){0,3}["${"`"}[]?[A-Za-z_][\w$]*["${"`"}\]]?)`;
const CREATED = new RegExp(
  String.raw`\bcreate\s+(?:or\s+(?:replace|alter)\s+)?(?:editionable\s+|external\s+|unlogged\s+)?(table|view|materialized\s+view|procedure|proc|function|package(?!\s+body))\s+(?:if\s+not\s+exists\s+)?${NAME}`,
  "gi",
);
// A comment after the name is blank here, however long. With two `\s*` side by side at the end, each
// way to share the blanks would be tried.
// Without `into`, a merge names its table only when a `using` follows: `merge join` names none.
const USED = new RegExp(
  String.raw`\b(from|join|insert\s+(?:into|overwrite(?:\s+table)?)|update|merge\s+into|merge(?!\s+into\b)(?=[^;]{0,200}\busing\b)|delete\s+from|truncate\s+table|alter\s+table(?:\s+if\s+exists)?(?:\s+only)?|references|exec(?:ute)?(?:\s+(?:function|procedure))?|call)\s+${NAME}(?!\s*(?:[.(]\s*)?=)`,
  "gi",
);
const WRITES = /^(?:insert|update|merge|delete|truncate)/i;
/** `WITH recent AS (`: a name for this one statement. */
const COMMON =
  /(?:\bwith(?:\s+recursive)?|,)\s+([A-Za-z_]\w*)\s*(?:\([^()]*\)\s*)?\bas\s*(?:materialized\s*)?\(/gi;

/** Where `from` is no clause but part of an expression: `extract(day from x)`, `is distinct from`. */
const NO_CLAUSE = /\bdistinct\s+$|\b(?:extract|trim|substring|overlay|position)\s*\([^()]*$/i;

function readSql(file: SourceFile, sql: string, at: number, finds: Finds, whole: boolean) {
  const own = new Set([...sql.matchAll(COMMON)].map((match) => match[1]!.toLowerCase()));
  const line = (index: number) => file.source.lineAt(at + index);
  for (const { 1: what, 2: name, index } of sql.matchAll(CREATED)) {
    const kind = what!.toLowerCase().replace(/\s+/g, " ");
    finds.provides(tableName(name!), file, line(index), kind === "table" ? "" : kind);
  }
  for (const { 0: found, 1: how, 2: name, index } of sql.matchAll(USED)) {
    if (own.has(name!.toLowerCase())) continue;
    if (!whole) {
      // In plain text these are words of a sentence.
      if (/^(?:exec|call|references)/i.test(how!)) continue;
      if (
        /^update$/i.test(how!) &&
        !/^\W{0,3}(?:\w+\s+)?set\b/i.test(
          sql.slice(index + found.length, index + found.length + 60),
        )
      )
        continue;
      if (
        /^(?:from|join)$/i.test(how!) &&
        /^\s*\(/.test(sql.slice(index + found.length, index + found.length + 5))
      )
        continue;
    }
    if (/^from$/i.test(how!) && NO_CLAUSE.test(sql.slice(Math.max(0, index - 80), index))) continue;
    finds.uses(tableName(name!), file, line(index), WRITES.test(how!) ? "writes" : "");
  }
}

/** SQL with nothing in its texts, and with the names that stand in quotes: `CREATE TABLE "limits"`. */
function withNames({ source: { bare, strings } }: SourceFile) {
  const parts: string[] = [];
  let last = 0;
  for (const { at, text } of strings) {
    if (bare[at - 1] === "'" || !/^[A-Za-z_][\w$]*$/.test(text)) continue;
    parts.push(bare.slice(last, at), text);
    last = at + text.length;
  }
  return parts.join("") + bare.slice(last);
}

/**
 * A string that holds SQL, or the part of a longer statement that names a table. Keywords in
 * capitals say so. In small letters "select a user from the list" is a sentence, so something
 * else has to look like SQL.
 */
const STATEMENT =
  /\b(?:SELECT\b[^]*\bFROM|INSERT\s+INTO|DELETE\s+FROM|MERGE\s+INTO|MERGE\b[^]*\bUSING|TRUNCATE\s+TABLE|CREATE\s+(?:TABLE|VIEW)|UPDATE\b[^]*\bSET)\b|^\s*(?:FROM|JOIN|LEFT JOIN|LEFT OUTER JOIN|INNER JOIN)\s+["[\w]/;
const SMALL_STATEMENT =
  /\bselect\s+(?:\*|distinct\b|count\s*\(|\w+\s*\(|[\w."]+\s*,|\w+\.\w+)[^]*\bfrom\s|\bselect\s+\w+\s+from\s+[\w."]+\s+(?:where|order\s+by|join|limit)\b|\binsert\s+into\s+[\w."`]+\s*(?:\(|values\b|select\b)|\bupdate\s+[\w."`]+\s+(?:\w+\s+)?set\s+[\w."`]+\s*=|\bdelete\s+from\s+[\w."`]+\s+where\b|\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?[\w."`]+\s*\(/i;

/** How mappers and migrations of several languages name a table. */
const MAPPED: [RegExp, "provides" | "uses", string[]][] = [
  [/@(?:Table|JoinTable|SecondaryTable|CollectionTable)\s*(?=\()/g, "uses", ["name"]],
  [/@Entity\s*(?=\(\s*(?:["'`]|\{\s*name))/g, "uses", ["name"]],
  [/@(?:Procedure|NamedStoredProcedureQuery)\s*(?=\()/g, "uses", ["procedureName", "procedure"]],
  [/\.withProcedureName\s*(?=\()/g, "uses", []],
  [/\[Table\s*(?=\()/g, "uses", ["Name"]],
  [/\.(?:ToTable|ToView)\s*(?=\()/g, "uses", ["name"]],
  [/\.CreateTable\s*(?=\()/g, "provides", ["name"]],
  [/\b(?:createTable|create_table|createTableIfNotExists)\s*(?=\()/g, "provides", ["name"]],
];

export function readTables(file: SourceFile, finds: Finds) {
  const { source, language, text } = file;
  if (language.name === "SQL") {
    readSql(file, withNames(file), 0, finds, true);
    return;
  }
  if (language.name === "COBOL") {
    for (const match of text.matchAll(/\bexec\s+sql\b([^]*?)\bend-exec\b/gi))
      readSql(file, match[1]!, match.index + match[0].indexOf(match[1]!), finds, false);
    return;
  }
  if (language.name === "XML") {
    // Liquibase, and the statements of MyBatis.
    if (/<databaseChangeLog\b/.test(text))
      for (const match of text.matchAll(
        /<(createTable|createView|insert|addColumn)\b[^>]*?\b(?:tableName|viewName)="([^"]+)"/g,
      ))
        finds.add(
          match[1]!.startsWith("create") ? "provides" : "uses",
          tableName(match[2]!),
          file,
          source.lineAt(match.index),
        );
    if (/<mapper\b[^>]*namespace=/.test(text)) readSql(file, source.code, 0, finds, false);
    return;
  }
  if (language.name === "YAML" && /\bdatabaseChangeLog\s*:/.test(text)) {
    for (const match of text.matchAll(
      /\bcreateTable:\s*(?:\n\s+(?!tableName)[^\n]*){0,6}\n\s+tableName:\s*["']?([\w.]+)/g,
    ))
      finds.provides(tableName(match[1]!), file, source.lineAt(match.index));
    return;
  }
  if (language.role !== "code") return;
  for (const { at, text: literal } of source.strings)
    if (
      literal.length > 8 &&
      literal.length < 40_000 &&
      (STATEMENT.test(literal) || SMALL_STATEMENT.test(literal))
    )
      readSql(file, literal, at, finds, false);
  for (const [pattern, role, names] of MAPPED)
    for (const match of source.code.matchAll(pattern)) {
      const list = argumentsAt(source.code, match.index + match[0].length)?.list ?? [];
      const [first = ""] = list;
      const { named, plain } = readArguments(
        /^\{/.test(first) ? (argumentsAt(first, 0)?.list ?? []) : list,
      );
      const given = names.map((name) => named.get(name)).find(Boolean) ?? plain[0];
      const name = given && textOf(given);
      if (name)
        finds.settled(file, name, (settled) =>
          finds.add(role, tableName(settled), file, source.lineAt(match.index)),
        );
    }
  if (language.name === "Python")
    for (const match of source.code.matchAll(/\b__tablename__\s*=\s*["']([\w.]+)["']/g))
      finds.uses(tableName(match[1]!), file, source.lineAt(match.index));
}
