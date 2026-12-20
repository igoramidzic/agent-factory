import type { Components, ExtraProps } from "react-markdown";
import type { Source } from "./source-preview";

type Element = NonNullable<ExtraProps["node"]>;
type Child = Element["children"][number];

// Match the qualified spelling emitted by citedAnswer. Only the working
// repository can be referenced by a short name, and only when unambiguous.
export function sourceLinks(files: Source[], open: (source: Source) => void) {
  const paths = new Map<string, Source | null>();
  for (const file of files) {
    const name = file.path;
    paths.set(name, paths.has(name) ? null : file);
  }
  for (const file of files) {
    if (file.path.includes("//")) continue;
    const name = file.path.split("/").at(-1)!;
    if (name !== file.path && !files.some((f) => f.path === name))
      paths.set(name, paths.has(name) ? null : file);
  }

  const names = [...paths.keys()]
    .sort((a, b) => b.length - a.length)
    .map((path) => path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const reference = new RegExp(
    String.raw`(?<![\p{L}\p{N}_./@-])(?:\./)?(${names})(?:[:#]L?(\d+)(?:[-–]L?(\d+))?)?(?![\p{L}\p{N}_/@-]|\.\w|[:#]L?\d)`,
    "gu",
  );
  const targets: Source[] = [];

  function button(match: RegExpMatchArray, children: Child[]): Element | undefined {
    const file = paths.get(match[1]!);
    if (!file) return;
    const start = Number(match[2]);
    const end = Number(match[3] ?? match[2]);
    const passage =
      match[2] === undefined
        ? 0
        : file.ranges.findIndex((r) => r.start <= start && start <= end && end <= r.end);
    if (passage < 0) return;
    const value = targets.push({ ...file, passage }) - 1;
    return { type: "element", tagName: "button", properties: { value: String(value) }, children };
  }

  function link(node: Child): Child[] {
    if (node.type === "element") {
      if (node.tagName === "pre") return [node];
      if (node.tagName === "a") {
        const href = node.properties.href;
        if (typeof href === "string") {
          const match = href.matchAll(reference).next().value;
          if (match?.[0] === href) return [button(match, node.children) ?? node];
        }
        return [node];
      }
      node.children = node.children.flatMap(link);
    }
    if (node.type !== "text") return [node];
    const parts: Child[] = [];
    let cursor = 0;
    for (const match of node.value.matchAll(reference)) {
      const target = button(match, [{ type: "text", value: match[0] }]);
      if (!target) continue;
      if (cursor < match.index)
        parts.push({ type: "text", value: node.value.slice(cursor, match.index) });
      parts.push(target);
      cursor = match.index + match[0].length;
    }
    if (cursor < node.value.length) parts.push({ type: "text", value: node.value.slice(cursor) });
    return parts;
  }

  const components: Components = {
    button: ({ value, children }) => (
      <button
        type="button"
        className="inline cursor-pointer text-left underline decoration-muted-foreground/60 underline-offset-4 hover:decoration-current focus-visible:ring-1 focus-visible:ring-ring"
        onClick={() => open(targets[Number(value)]!)}
      >
        {children}
      </button>
    ),
  };
  return {
    components,
    rehypePlugins: [
      () => (tree: Pick<Element, "children">) => {
        tree.children = tree.children.flatMap(link);
      },
    ],
  };
}
