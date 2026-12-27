/** What a repository is, in its own words: its readme, its owners and what it is built with. */

import { sensitive } from "@af/core";

const README = /^(?:docs\/)?readme(?:\.(?:md|mdx|adoc|rst|txt))?$/i;
export const isReadme = (path: string) => README.test(path);
export const isOwners = (path: string) =>
  /^(?:\.gitlab\/|\.github\/|docs\/)?CODEOWNERS$/.test(path);
export const isCatalog = (path: string) => /(?:^|\/)catalog-info\.ya?ml$/.test(path);

const EXCERPT = 1500;

/** The first sentences of a readme, without badges, pictures, code and lists of contents. */
export function excerptOf(text: string) {
  const plain = text
    .slice(0, EXCERPT * 8)
    .replace(/<!--[^]*?-->|^(`{3,}|~{3,})[^]*?^\1.*$/gm, "")
    .replace(/!\[[^[\]]{0,200}\](?:\([^()\n]{0,500}\)|\[[^[\]\n]{0,200}\])/g, "")
    .replace(/\[([^[\]]{0,300})\](?:\([^()\n]{0,500}\)|\[[^[\]\n]{0,200}\])/g, "$1")
    .replace(/^[ \t]*\[[^\]\n]+\]:[ \t].*$/gm, "")
    .replace(/<[^<>]{1,300}>/g, "");
  const kept: string[] = [];
  let length = 0;
  for (const line of plain.split("\n")) {
    const words = line.replace(/^[\s#>*=_|:-]+|[\s*_|]+$/g, "").replace(/[*`]/g, "");
    if (!/\p{L}{2}/u.test(words) || sensitive.test(words)) continue;
    if (/^(?:table of )?contents?$/i.test(words)) continue;
    kept.push(words);
    length += words.length + 1;
    if (length > EXCERPT) break;
  }
  return kept.join("\n").slice(0, EXCERPT);
}

/** Who looks after all of it: the owners of `*` or `/`. */
export function ownersOf(text: string) {
  const owners = text
    .split("\n")
    .filter((line) => /^\s*(?:\*|\/|\/?\*\*)\s/.test(line))
    .flatMap((line) => line.replace(/#.*$/, "").trim().split(/\s+/).slice(1));
  return [...new Set(owners.filter((owner) => /^@[\w./-]+$/.test(owner)))].slice(0, 8);
}

/** The entities of a Backstage catalog file, where a team states what others have to infer. */
export function catalogFacts(documents: unknown[]) {
  for (const document of documents) {
    const { kind, metadata, spec } = (document ?? {}) as Record<
      string,
      Record<string, unknown> | undefined
    >;
    if (typeof kind !== "string" || !/^(?:Component|API|Resource|System)$/.test(kind)) continue;
    const text = (value: unknown) =>
      typeof value === "string" && !sensitive.test(value) ? value.slice(0, 200) : undefined;
    return {
      description: text(metadata?.description),
      owner: text(spec?.owner),
      system: text(spec?.system),
      lifecycle: text(spec?.lifecycle),
    };
  }
  return {};
}
