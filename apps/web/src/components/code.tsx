import { common, createLowlight } from "lowlight";
import { Fragment, useMemo, type ReactNode } from "react";

const lowlight = createLowlight(common);
type Parts = ReturnType<typeof lowlight.highlight>["children"];

/** Colouring blocks the page while it runs. Longer files are shown plain. */
const LIMIT = 100_000;

/** The theme's own colors, by what the grammar calls a part. Others keep the text's color. */
const STYLES: Record<string, string> = {
  ...of("text-info", "keyword", "name", "selector-tag", "doctag"),
  ...of("text-info font-medium", "section"),
  ...of("text-positive", "string", "regexp", "addition", "link", "code"),
  ...of("text-warning", "number", "literal", "symbol", "built_in", "type", "bullet"),
  ...of("text-negative", "deletion"),
  ...of("text-muted-foreground", "meta"),
  ...of("text-muted-foreground italic", "comment", "quote"),
  ...of("font-medium", "title", "strong"),
  ...of("italic", "emphasis"),
  // Code inside a string is code again.
  ...of("text-foreground", "subst"),
};
function of(style: string, ...parts: string[]) {
  return Object.fromEntries(parts.map((part) => [part, style]));
}

function render(parts: Parts): ReactNode {
  return parts.map((part, index) => {
    if (part.type === "text") return <Fragment key={index}>{part.value}</Fragment>;
    if (part.type !== "element") return null;
    const [name] = part.properties["className"] as string[];
    return (
      <span key={index} className={STYLES[name!.replace("hljs-", "")]}>
        {render(part.children)}
      </span>
    );
  });
}

/** Code in color, by the extension of its name. Without a grammar for it, as it is. */
export default function Code({ name, content }: { name: string; content: string }) {
  return useMemo(() => {
    const language = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
    return content.length <= LIMIT && lowlight.registered(language)
      ? render(lowlight.highlight(language, content).children)
      : content;
  }, [name, content]);
}
