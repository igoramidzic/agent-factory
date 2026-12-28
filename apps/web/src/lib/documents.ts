import { fileLines, pendingSection } from "@af/core/api-contract";
import type { ExtraProps } from "react-markdown";
import { citedPlace, type Source } from "@/lib/sources";
import type { TimelineItem, WrittenDocument } from "@/lib/timeline";

/** A document at its latest version, with every save that led there, oldest first. */
export type KnownDocument = WrittenDocument & { saves: readonly WrittenDocument[] };

/** The documents a chat's agent wrote, in the order it started them. */
export function knownDocuments(items: readonly TimelineItem[]): KnownDocument[] {
  const documents = new Map<string, KnownDocument>();
  for (const item of items) {
    if (item.kind !== "tool" || !item.document) continue;
    const saves = [...(documents.get(item.document.id)?.saves ?? []), item.document];
    documents.set(item.document.id, { ...item.document, saves });
  }
  return [...documents.values()];
}

/**
 * What the files that a version names open. The agent rarely reads a file again to change
 * something else, so one that a save has nothing on opens as it did in the version before.
 */
export function documentSources(saves: readonly WrittenDocument[], version: number) {
  const files = new Map<string, Source>();
  for (const save of saves)
    if (save.version <= version)
      for (const [index, { file, citation }] of (save.sources ?? []).entries())
        files.set(file, {
          seq: save.saved,
          index,
          ...citedPlace(citation),
          // Without lines of its own, it is the whole file that was meant.
          ranges: fileLines(file) ? [{ start: citation.startLine, end: citation.endLine }] : [],
        });
  return files;
}

type Element = NonNullable<ExtraProps["node"]>;
type Parent = { children: Element["children"] };
/** Marks the element that stands where a section is still to be written. */
export const PENDING_CLASS = "document-pending";

/**
 * A rehype plugin. The comments of a document are not part of its text: one that says what a
 * section will hold is shown in its place while it is `shown`, and the rest are left out.
 */
export function rehypeComments({ shown }: { shown: boolean }) {
  return function transform(parent: Parent) {
    parent.children = parent.children.flatMap((child): Element["children"] => {
      const node = child as Element | { type: "raw"; value: string } | { type: "text" };
      if (node.type === "element") transform(node);
      if (node.type !== "raw" || !node.value.trimStart().startsWith("<!--")) return [child];
      return node.value.split("\n").flatMap((line): Element[] => {
        const text = shown && pendingSection(line);
        return text
          ? [
              {
                type: "element",
                tagName: "div",
                properties: { className: [PENDING_CLASS] },
                children: [{ type: "text", value: text }],
              },
            ]
          : [];
      });
    });
  };
}

const attribute = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

/**
 * What a page the agent wrote may do: run its own inline scripts and styles, and nothing
 * else. It may have been told what to do by a repository or web page the agent read, so it
 * can reach no server that it could send anything to.
 */
const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "webrtc 'block'",
].join("; ");

/** Links lead nowhere from inside the frame, so only those within the page do anything. */
const PAGE_LINKS = `<script>addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[href]");if(!a)return;e.preventDefault();var h=a.getAttribute("href");if(h[0]!=="#")return;var id=h.slice(1);try{id=decodeURIComponent(id)}catch(_){}var t=id&&document.getElementById(id);if(t)t.scrollIntoView();else if(!id||id==="top")scrollTo(0,0)});document.currentScript.remove()</script>`;

/**
 * The source of the frame a page is shown in. The page sits in a frame of its own inside it:
 * a policy cannot stop a page from leaving for another address, but it can stop the frames
 * within it, and those inherit everything else.
 */
export function pageFrame(content: string): string {
  return (
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}">` +
    `<style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style>` +
    `<iframe sandbox="allow-scripts" title="Page" srcdoc="${attribute(PAGE_LINKS + content)}"></iframe>`
  );
}

/** Shown as a picture, a drawing runs no scripts and loads nothing. */
export const drawingUrl = (content: string) =>
  "data:image/svg+xml;charset=utf-8," + encodeURIComponent(content);

/** The rows of a comma-separated table. Quotes may hold commas, line breaks and doubled quotes. */
export function csvRows(content: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const text = content.replace(/^\uFEFF/, "");
  const endRow = () => {
    row.push(cell);
    if (row.length > 1 || cell) rows.push(row);
    row = [];
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += c;
        i++;
      } else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n") endRow();
    else if (c !== "\r" || text[i + 1] !== "\n") cell += c;
  }
  endRow();
  return rows;
}

const TYPES: Record<string, string> = {
  md: "text/markdown",
  html: "text/html",
  svg: "image/svg+xml",
  csv: "text/csv",
  diagram: "application/json",
};
/** Saves a file from the page to the reader's computer. */
export function saveFile(name: string, content: string | Uint8Array<ArrayBuffer>, type?: string) {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  const url = URL.createObjectURL(
    new Blob([content], { type: type ?? `${TYPES[extension] ?? "text/plain"};charset=utf-8` }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
