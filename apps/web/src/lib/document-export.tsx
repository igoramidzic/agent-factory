/** Word files and printable pages from a Markdown document. Loaded only when one is asked for. */
import { strToU8, zipSync } from "fflate";
import type { Definition, List, Nodes, PhrasingContent, Root, RootContent, Table } from "mdast";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { rehypeComments } from "@/lib/documents";

export const WORD_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** XML cannot hold most control characters, not even escaped. */
const xml = (text: string) =>
  text
    .replace(/(?![\t\n\r])[\p{Cc}\uFFFE\uFFFF]/gu, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const NAMESPACES =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const RELATIONS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const outside = (url: string) => /^(https?|mailto):/i.test(url);

/** The text column of the page, in twentieths of a point: Letter with one-inch margins. */
const WIDTH = 9360;
const BULLETS = 1;

type Place = { style?: string; indent?: number; list?: { id: number; level: number } };
type Look = { bold?: true; italic?: true; strike?: true; style?: "Code" | "Hyperlink" };

class WordBody {
  readonly links: string[] = [];
  /** Where each numbered list starts. A list has numbering of its own, or it would go on. */
  readonly numbered: { level: number; start: number }[] = [];
  private readonly definitions = new Map<string, Definition>();
  private readonly notes = new Map<string, number>();
  private readonly noteTexts = new Map<string, RootContent[]>();

  constructor(private readonly root: Root) {
    this.define(root);
  }

  /** What links and notes refer to counts for the whole document, wherever it stands. The first wins. */
  private define(node: Nodes) {
    if (node.type === "definition" && !this.definitions.has(node.identifier))
      this.definitions.set(node.identifier, node);
    if (node.type === "footnoteDefinition" && !this.noteTexts.has(node.identifier))
      this.noteTexts.set(node.identifier, node.children);
    if ("children" in node) for (const child of node.children) this.define(child);
  }

  render(): string {
    const body = this.blocks(this.root.children, {});
    let notes = "";
    // A note can refer to another one, which the map then goes on to.
    for (const [id, number] of this.notes) {
      const text = this.noteTexts.get(id);
      if (text) notes += this.paragraph(this.run(`${number}. `, {}), {}) + this.blocks(text, {});
    }
    return body + (notes && this.rule() + notes);
  }

  private paragraph(runs: string, { style, indent, list }: Place, extra = "") {
    const properties =
      (style ? `<w:pStyle w:val="${style}"/>` : "") +
      (list
        ? `<w:numPr><w:ilvl w:val="${list.level}"/><w:numId w:val="${list.id}"/></w:numPr>`
        : "") +
      extra +
      (indent && !list ? `<w:ind w:left="${indent}"/>` : "");
    return `<w:p>${properties && `<w:pPr>${properties}</w:pPr>`}${runs}</w:p>`;
  }
  private rule() {
    return this.paragraph(
      "",
      {},
      '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>',
    );
  }
  private run(text: string, look: Look) {
    const properties =
      (look.style ? `<w:rStyle w:val="${look.style}"/>` : "") +
      (look.bold ? "<w:b/>" : "") +
      (look.italic ? "<w:i/>" : "") +
      (look.strike ? "<w:strike/>" : "");
    const lines = text.split("\n").map((line) => `<w:t xml:space="preserve">${xml(line)}</w:t>`);
    return `<w:r>${properties && `<w:rPr>${properties}</w:rPr>`}${lines.join("<w:br/>")}</w:r>`;
  }
  private link(url: string, content: string) {
    if (!outside(url)) return content;
    this.links.push(url);
    return `<w:hyperlink r:id="link${this.links.length}">${content}</w:hyperlink>`;
  }

  private inline(nodes: readonly PhrasingContent[], look: Look = {}): string {
    return nodes
      .map((node): string => {
        switch (node.type) {
          case "text":
            // A line break in the source of a paragraph is only a space.
            return this.run(node.value.replace(/\s*\n\s*/g, " "), look);
          case "strong":
            return this.inline(node.children, { ...look, bold: true });
          case "emphasis":
            return this.inline(node.children, { ...look, italic: true });
          case "delete":
            return this.inline(node.children, { ...look, strike: true });
          case "inlineCode":
            return this.run(node.value, { ...look, style: "Code" });
          case "break":
            return "<w:r><w:br/></w:r>";
          case "link":
            return this.link(node.url, this.inline(node.children, linked(node.url, look)));
          case "linkReference": {
            const url = this.definitions.get(node.identifier)?.url ?? "";
            return this.link(url, this.inline(node.children, linked(url, look)));
          }
          // As in the chat, pictures are links: nothing is loaded on the reader's behalf.
          case "image":
            return this.link(node.url, this.run(node.alt || node.url, linked(node.url, look)));
          case "imageReference": {
            const url = this.definitions.get(node.identifier)?.url ?? "";
            return this.link(url, this.run(node.alt || url, linked(url, look)));
          }
          case "footnoteReference": {
            const number = this.notes.get(node.identifier) ?? this.notes.size + 1;
            this.notes.set(node.identifier, number);
            return `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>${number}</w:t></w:r>`;
          }
          case "html":
            return comment(node.value) ? "" : this.run(node.value, look);
          default:
            return "";
        }
      })
      .join("");
  }

  private blocks(nodes: readonly RootContent[], place: Place): string {
    return nodes.map((node) => this.block(node, place)).join("");
  }
  private block(node: RootContent, place: Place): string {
    switch (node.type) {
      case "heading":
        return this.paragraph(this.inline(node.children), {
          ...place,
          style: "Heading" + node.depth,
        });
      case "paragraph":
        return this.paragraph(this.inline(node.children), place);
      case "blockquote":
        return this.blocks(node.children, {
          style: "Quote",
          indent: (place.indent ?? 0) + 360,
        });
      case "code":
        return this.paragraph(this.run(node.value, {}), {
          style: "CodeBlock",
          ...(place.indent && { indent: place.indent }),
        });
      case "html":
        if (comment(node.value)) return "";
        return this.paragraph(this.run(node.value, {}), place);
      case "thematicBreak":
        return this.rule();
      case "list":
        return this.list(node, place.list ? place.list.level + 1 : 0);
      case "table":
        return this.table(node);
      default:
        return "";
    }
  }
  private list(node: List, depth: number): string {
    // Word numbers nine levels.
    const level = Math.min(depth, 8);
    if (node.ordered) this.numbered.push({ level, start: node.start ?? 1 });
    const id = node.ordered ? BULLETS + this.numbered.length : BULLETS;
    return node.children
      .map((item) => {
        const box = typeof item.checked === "boolean" ? (item.checked ? "☒ " : "☐ ") : "";
        const [first, ...rest] = item.children;
        const marker = { style: "ListParagraph", list: { id, level } };
        const lead =
          first?.type === "paragraph"
            ? this.paragraph((box && this.run(box, {})) + this.inline(first.children), marker)
            : this.paragraph(box && this.run(box, {}), marker);
        return (
          lead +
          (first?.type === "paragraph" ? rest : item.children)
            .map((child) =>
              child.type === "list"
                ? this.list(child, depth + 1)
                : this.block(child, { style: "ListParagraph", indent: 720 * (level + 1) }),
            )
            .join("")
        );
      })
      .join("");
  }
  private table(node: Table): string {
    const columns = Math.max(1, ...node.children.map((row) => row.children.length));
    const width = Math.floor(WIDTH / columns);
    const rows = node.children.map((row, index) => {
      const cells = Array.from({ length: columns }, (_, column) => {
        const align = node.align?.[column];
        const runs = this.inline(row.children[column]?.children ?? [], index ? {} : { bold: true });
        return (
          `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>` +
          (index ? "" : '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>') +
          `</w:tcPr>${this.paragraph(
            runs,
            { style: "TableText" },
            align && align !== "left" ? `<w:jc w:val="${align}"/>` : "",
          )}</w:tc>`
        );
      });
      return `<w:tr>${index ? "" : "<w:trPr><w:tblHeader/></w:trPr>"}${cells.join("")}</w:tr>`;
    });
    // Without a paragraph after it, a table would touch the next one.
    return (
      `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="${width * columns}" w:type="dxa"/></w:tblPr>` +
      `<w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(columns)}</w:tblGrid>${rows.join("")}</w:tbl>` +
      this.paragraph("", { style: "TableText" })
    );
  }
}
const comment = (html: string) => html.trimStart().startsWith("<!--");
const linked = (url: string, look: Look): Look =>
  outside(url) ? { ...look, style: "Hyperlink" } : look;

const heading = (level: number, size: number, before: number) =>
  `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="100"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`;
const paragraphStyle = (id: string, name: string, paragraph: string, run = "") =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:pPr>${paragraph}</w:pPr>${run && `<w:rPr>${run}</w:rPr>`}</w:style>`;
const MONO = '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>';
const STYLES =
  `${HEAD}<w:styles ${NAMESPACES}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
  [40, 30, 26, 24, 22, 22].map((size, i) => heading(i + 1, size, i ? 280 : 0)).join("") +
  paragraphStyle("ListParagraph", "List Paragraph", '<w:spacing w:after="60"/>') +
  paragraphStyle(
    "Quote",
    "Quote",
    '<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="BFBFBF"/></w:pBdr>',
    '<w:color w:val="595959"/>',
  ) +
  paragraphStyle(
    "CodeBlock",
    "Code Block",
    '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:spacing w:line="240" w:lineRule="auto"/>',
    MONO + '<w:sz w:val="18"/>',
  ) +
  paragraphStyle("TableText", "Table Text", '<w:spacing w:before="40" w:after="40"/>') +
  `<w:style w:type="character" w:styleId="Code"><w:name w:val="Inline Code"/><w:rPr>${MONO}<w:sz w:val="20"/></w:rPr></w:style>` +
  '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>' +
  `<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>${[
    "top",
    "left",
    "bottom",
    "right",
    "insideH",
    "insideV",
  ]
    .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`)
    .join(
      "",
    )}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`;

function numbering(lists: WordBody["numbered"]) {
  const levels = (format: string, text: (level: number) => string) =>
    Array.from(
      { length: 9 },
      (_, level) =>
        `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text(level)}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (level + 1)}" w:hanging="360"/></w:pPr></w:lvl>`,
    ).join("");
  return (
    `${HEAD}<w:numbering ${NAMESPACES}>` +
    `<w:abstractNum w:abstractNumId="0">${levels("bullet", (level) => ["•", "◦", "▪"][level % 3]!)}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="1">${levels("decimal", (level) => `%${level + 1}.`)}</w:abstractNum>` +
    `<w:num w:numId="${BULLETS}"><w:abstractNumId w:val="0"/></w:num>` +
    lists
      .map(
        ({ level, start }, index) =>
          `<w:num w:numId="${BULLETS + index + 1}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="${level}"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`,
      )
      .join("") +
    "</w:numbering>"
  );
}

/** A Word file with the document's headings, lists, tables and links. */
export function wordFile(title: string, markdown: string): Uint8Array<ArrayBuffer> {
  const root = unified().use(remarkParse).use(remarkGfm).parse(markdown);
  const word = new WordBody(root);
  const body = word.render();
  const part = (name: string, type: string) =>
    `<Override PartName="${name}" ContentType="application/vnd.openxmlformats-${type}+xml"/>`;
  const files = {
    "[Content_Types].xml":
      `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      part("/word/document.xml", "officedocument.wordprocessingml.document.main") +
      part("/word/styles.xml", "officedocument.wordprocessingml.styles") +
      part("/word/numbering.xml", "officedocument.wordprocessingml.numbering") +
      part("/docProps/core.xml", "package.core-properties") +
      "</Types>",
    "_rels/.rels": `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="document" Type="${RELATIONS}/officeDocument" Target="word/document.xml"/><Relationship Id="properties" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    "docProps/core.xml": `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(title)}</dc:title></cp:coreProperties>`,
    "word/document.xml": `${HEAD}<w:document ${NAMESPACES}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": STYLES,
    "word/numbering.xml": numbering(word.numbered),
    "word/_rels/document.xml.rels":
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="${RELATIONS}/styles" Target="styles.xml"/><Relationship Id="numbering" Type="${RELATIONS}/numbering" Target="numbering.xml"/>` +
      word.links
        .map(
          (url, index) =>
            `<Relationship Id="link${index + 1}" Type="${RELATIONS}/hyperlink" Target="${xml(url)}" TargetMode="External"/>`,
        )
        .join("") +
      "</Relationships>",
  };
  return zipSync(
    Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])),
  );
}

const PRINT_STYLE =
  "@page{margin:2cm}body{font:11pt/1.5 system-ui,sans-serif;color:#000;background:#fff;margin:0}h1{font-size:20pt}h2{font-size:15pt}h3{font-size:13pt}h1,h2,h3,h4{line-height:1.25;margin:1.2em 0 .4em;break-after:avoid}h1:first-child{margin-top:0}p,ul,ol,blockquote,pre,table{margin:0 0 .8em}a{color:inherit}blockquote{margin-left:0;padding-left:1em;border-left:2px solid #bbb;color:#444}code,pre{font-family:ui-monospace,monospace;font-size:.88em}pre{white-space:pre-wrap;background:#f3f3f3;padding:.8em;break-inside:avoid}table{border-collapse:collapse}th,td{border:1px solid #bbb;padding:.3em .6em;text-align:left;vertical-align:top}th{background:#f3f3f3}tr{break-inside:avoid}hr{border:0;border-top:1px solid #bbb}";

/** The document as a page of its own, for printing. It holds no scripts and loads nothing. */
export function printablePage(title: string, markdown: string): string {
  return renderToStaticMarkup(
    <html lang="en">
      <head>
        <meta
          httpEquiv="Content-Security-Policy"
          content="default-src 'none'; style-src 'unsafe-inline'"
        />
        <title>{title}</title>
        <style dangerouslySetInnerHTML={{ __html: PRINT_STYLE }} />
      </head>
      <body>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[[rehypeComments, { shown: false }]]}
          components={{
            img: ({ src, alt }) =>
              typeof src === "string" ? <a href={src}>{alt || src}</a> : null,
          }}
        >
          {markdown}
        </ReactMarkdown>
      </body>
    </html>,
  );
}

let printing: HTMLIFrameElement | undefined;
/** Opens the browser's print dialog, which can save the document as a PDF. */
export function printDocument(title: string, markdown: string) {
  // The dialog may still be reading the last one, so it is only cleared by the next.
  printing?.remove();
  const frame = (printing = document.createElement("iframe"));
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
  frame.srcdoc = "<!doctype html>" + printablePage(title, markdown);
  frame.addEventListener("load", () => {
    // Browsers offer the title of the page around the frame as the file's name.
    const before = document.title;
    document.title = title;
    frame.contentWindow?.print();
    setTimeout(() => {
      if (document.title === title) document.title = before;
    }, 1000);
  });
  document.body.append(frame);
}
