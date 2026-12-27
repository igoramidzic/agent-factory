/** A small XML reader for build files. It resolves no entities and loads nothing. */

export interface Element {
  name: string;
  /** Where its tag starts. */
  at: number;
  attributes: Record<string, string>;
  children: Element[];
  text: string;
}

const TOKEN =
  /<!--[^]*?(?:-->|$)|<!\[CDATA\[([^]*?)(?:\]\]>|$)|<\?[^]*?(?:\?>|$)|<!\w[^>]*>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|[^<]+/g;
const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const plain = (text: string) =>
  text.replace(/&(lt|gt|amp|quot|apos);/g, (_, name: string) => ENTITIES[name]!);

const DEEPEST = 60;

export function readXml(text: string): Element {
  const root: Element = { name: "", at: 0, attributes: {}, children: [], text: "" };
  const open = [root];
  for (const match of text.matchAll(TOKEN)) {
    const [token, cdata, closing, name, attributes = "", empty] = match;
    const inside = open.at(-1)!;
    if (closing) {
      const at = open.findLastIndex((element) => element.name === closing);
      if (at > 0) open.length = at;
    } else if (name) {
      const element: Element = { name, at: match.index, attributes: {}, children: [], text: "" };
      for (const [, key, double, single] of attributes.matchAll(ATTRIBUTE))
        element.attributes[key!] = plain(double ?? single ?? "");
      inside.children.push(element);
      if (!empty && open.length < DEEPEST) open.push(element);
    } else if (cdata !== undefined) inside.text += cdata;
    else if (!token.startsWith("<")) inside.text += plain(token);
  }
  return root;
}

export const child = (element: Element | undefined, name: string) =>
  element?.children.find((entry) => entry.name === name);
export const textIn = (element: Element | undefined, name: string) =>
  child(element, name)?.text.trim() ?? "";
/** The elements below a path of names, such as `dependencies` and then `dependency`. */
export const below = (element: Element | undefined, ...path: string[]): Element[] =>
  path.reduce<Element[]>(
    (found, name) => found.flatMap((entry) => entry.children.filter((e) => e.name === name)),
    element ? [element] : [],
  );
/** Every element of that name, at any depth. */
export function everywhere(element: Element, name: string, found: Element[] = []): Element[] {
  for (const entry of element.children) {
    if (entry.name === name) found.push(entry);
    everywhere(entry, name, found);
  }
  return found;
}
