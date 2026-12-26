import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { notice } from "@/lib/notice";

/** Plain elements, so a message takes on the style of wherever it is pasted. */
const components: Components = {
  a: ({ href, children }) => (
    <a href={href && new URL(href, window.location.origin).href}>{children}</a>
  ),
  // Shown as links in the chat too: rendering a picture would load it.
  img: ({ src, alt }) => (typeof src === "string" ? <a href={src}>{alt || src}</a> : null),
};

export function CopiedMarkdown({
  text,
  rehypePlugins,
}: { text: string } & Pick<Options, "rehypePlugins">) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={rehypePlugins}
      components={components}
    >
      {text}
    </ReactMarkdown>
  );
}

/** The chat shows a line break inside a paragraph as one, which HTML would not. */
function keepLineBreaks(root: HTMLElement) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    const parent = text.parentElement!;
    // Blank text outside a paragraph only separates blocks.
    if (parent.closest("pre") || (!text.data.trim() && !parent.closest("p"))) continue;
    const lines = text.data.split("\n");
    if (lines.length > 1)
      text.replaceWith(
        ...lines.flatMap((line, index) => (index ? [document.createElement("br"), line] : [line])),
      );
  }
}

function inlineText(node: Node): string {
  if (node instanceof Text) return node.data.replace(/[ \t\n]+/g, " ");
  if (node instanceof HTMLBRElement) return "\n";
  if (node instanceof HTMLInputElement) return node.checked ? "[x]" : "[ ]";
  return [...node.childNodes].map(inlineText).join("");
}

/** What the message reads as where only text can go: no Markdown, lists still listed. */
function plainText(root: Element, gap = "\n\n"): string {
  const blocks: string[] = [];
  let line = "";
  const add = (block: string) => {
    if (line.trim()) blocks.push(line.replace(/ *\n */g, "\n").trim());
    line = "";
    if (block) blocks.push(block);
  };
  for (const node of root.childNodes) {
    if (!(node instanceof HTMLElement)) line += inlineText(node);
    else if (node instanceof HTMLPreElement) add(node.textContent.replace(/\n$/, ""));
    else if (node instanceof HTMLUListElement || node instanceof HTMLOListElement) {
      const start = node instanceof HTMLOListElement ? node.start : undefined;
      add(
        [...node.children]
          .map((item, index) => {
            const marker = start === undefined ? "• " : `${start + index}. `;
            return (
              marker + plainText(item, "\n").replaceAll("\n", "\n" + " ".repeat(marker.length))
            );
          })
          .join("\n"),
      );
    } else if (node instanceof HTMLTableElement)
      add(
        [...node.rows]
          .map((row) => [...row.cells].map((cell) => inlineText(cell).trim()).join("\t"))
          .join("\n"),
      );
    else if (/^(P|H[1-6]|BLOCKQUOTE|DIV|SECTION|HR)$/.test(node.tagName)) add(plainText(node));
    else line += inlineText(node);
  }
  add("");
  return blocks.join(gap);
}

/** Copies what is rendered with its formatting, and as clean text where only text can go. */
export async function copyFormatted(content: ReactNode, what: string) {
  try {
    const element = document.createElement("div");
    const root = createRoot(element);
    flushSync(() => root.render(content));
    const copied = element.cloneNode(true) as HTMLElement;
    root.unmount();
    keepLineBreaks(copied);
    const text = plainText(copied);
    if (typeof ClipboardItem === "undefined") await navigator.clipboard.writeText(text);
    else
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([copied.innerHTML], { type: "text/html" }),
          "text/plain": new Blob([text], { type: "text/plain" }),
        }),
      ]);
    notice.success(what + " copied", "copy");
  } catch {
    notice.error("Could not copy " + what.toLowerCase(), "copy");
  }
}
