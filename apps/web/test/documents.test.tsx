// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { DocumentContent, EventDto, TaskDetailDto } from "@af/core/api-contract";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildTimeline, threadEntries, toolLabel, type ToolItem } from "../src/lib/activity";
import Code from "../src/components/code";
import { printablePage, wordFile } from "../src/lib/document-export";
import { csvRows, drawingUrl, knownDocuments, pageFrame } from "../src/lib/documents";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const TASK = "00000000-0000-4000-8000-000000000000";
const at = "2026-12-24T12:00:00.000Z";
const PLAN = { id: "00000000-0000-4000-8000-000000000001", name: "plan.md", title: "Launch plan" };
const COSTS = { id: "00000000-0000-4000-8000-000000000002", name: "costs.csv", title: "Costs" };

let seq = 0;
const event = (type: EventDto["type"], payload: Record<string, unknown>): EventDto => ({
  seq: ++seq,
  taskId: TASK,
  type,
  payload,
  createdAt: at,
});
type Saved = { version: number; pending?: number };
const start = (tool: string, id: string, document: object, summary = PLAN.name) =>
  event("agent.tool", {
    tool,
    toolCallId: id,
    messageId: "m",
    phase: "started",
    summary,
    ...document,
  });
const finish = (tool: string, id: string, result: object) =>
  event("agent.tool", {
    tool,
    toolCallId: id,
    messageId: "m",
    phase: "finished",
    durationMs: 9,
    isError: false,
    ...result,
  });
const save = (tool: string, id: string, saved: Saved, ref = PLAN) => [
  start(tool, id, {}, ref.name),
  finish(tool, id, { document: { ...ref, ...saved } }),
];
const completed = (messageId = "m") =>
  event("task.completed", {
    messageId,
    turn: 1,
    summary: "The plan is ready.",
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
    timing: { totalMs: 4000, firstTokenMs: null, firstReadMs: null, firstAnswerMs: null },
  });

const OUTLINE = "# Launch plan\n\nDecember 24, 2026\n\n## Goals\n\n<!-- pending: Three goals -->";
/** What the service holds, by document and version. */
let contents: Record<string, string[]>;
function openTask(
  events: EventDto[],
  task: Partial<TaskDetailDto> = {},
  client: Partial<AgentFactoryClient> = {},
) {
  vi.stubGlobal("scrollTo", vi.fn());
  const document = vi.fn(
    async (_: string, id: string, version?: number): Promise<DocumentContent> => {
      const ref = [PLAN, COSTS].find((known) => known.id === id)!;
      const versions = contents[id]!;
      const shown = version ?? versions.length;
      return {
        ...ref,
        version: shown,
        content: versions[shown - 1]!,
        versions: versions.map((_, index) => ({ version: index + 1, createdAt: at })),
      };
    },
  );
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${TASK}`,
    client: {
      getTask: async () =>
        taskDetail({
          id: TASK,
          title: "Plan the launch",
          prompt: "Write a launch plan",
          workflow: "conversation",
          status: "completed",
          ...task,
        }),
      listEvents: async () => ({ events }),
      async *streamEvents() {
        yield* [];
      },
      document,
      ...client,
    },
  });
  return { user: userEvent.setup(), document };
}
const panel = () => within(screen.getByRole("region", { name: "Side panel" }));

beforeEach(() => {
  seq = 0;
  contents = { [PLAN.id]: [OUTLINE], [COSTS.id]: ['Item,Cost\n"Rent, office",5'] };
});
afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

it("opens a document as it is written and fills it in while its sections shimmer", async () => {
  // Wide enough for the panel to leave the chat in view.
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  const arrivals: EventDto[] = [];
  let wake = () => {};
  const send = (...events: EventDto[]) =>
    act(async () => {
      arrivals.push(...events);
      wake();
    });
  openTask(
    [],
    { status: "running" },
    {
      async *streamEvents() {
        for (;;) {
          while (arrivals.length) yield arrivals.shift()!;
          await new Promise<void>((resolve) => (wake = resolve));
        }
      },
    },
  );
  await screen.findByText("Thinking");
  expect(screen.queryByRole("tab", { name: "Launch plan" })).toBeNull();

  // The start of the call already names it: nothing waits for the outline.
  contents[PLAN.id] = ["# Launch plan\n\n<!-- pending: Outlining the document -->"];
  await send(start("write_document", "1", { document: { ...PLAN, version: 1, pending: 1 } }));
  expect(await screen.findByRole("tab", { name: "Launch plan" })).toBeTruthy();
  const shimmering = async (text: string) =>
    expect((await panel().findByText(text)).className).toContain("shimmer");
  await shimmering("Outlining the document");

  contents[PLAN.id] = [OUTLINE];
  await send(finish("write_document", "1", { document: { ...PLAN, version: 1, pending: 1 } }));
  await shimmering("Three goals");
  expect(panel().getByRole("heading", { name: "Goals", level: 2 })).toBeTruthy();
  expect(screen.getByRole("button", { name: /Launch plan ?plan\.md · Writing/ })).toBeTruthy();

  // Filled in place: the same version, read again because it was saved again.
  contents[PLAN.id] = [OUTLINE.replace(/<!--.*-->/, "1. Ship it")];
  await send(...save("edit_document", "2", { version: 1 }));
  expect(await panel().findByText("Ship it")).toBeTruthy();
  expect(panel().queryByText("Three goals")).toBeNull();
  expect(panel().queryByRole("button", { name: /Version/ })).toBeNull();
});

it("keeps a turn's documents in view above its answer, and leaves the panel closed on a visit", async () => {
  contents[PLAN.id] = ["# Launch plan\n\nFirst", "# Launch plan\n\nSecond"];
  const { user, document } = openTask([
    ...save("write_document", "1", { version: 1 }),
    ...save("edit_document", "2", { version: 2 }),
    ...save("write_document", "3", { version: 1 }, COSTS),
    completed(),
  ]);
  const cards = within(await screen.findByRole("list", { name: "Activity" })).getByRole("list", {
    name: "Documents",
  });
  expect(
    within(cards)
      .getAllByRole("button")
      .map((card) => card.textContent),
  ).toEqual(["Launch planplan.md · Version 2", "Costscosts.csv"]);
  expect(
    cards.compareDocumentPosition(screen.getByText("The plan is ready.")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.queryByRole("tab")).toBeNull();
  expect(document).not.toHaveBeenCalled();

  await user.click(within(cards).getByRole("button", { name: /Launch plan/ }));
  expect(await panel().findByText("Second")).toBeTruthy();
  await user.click(panel().getByRole("button", { name: "Version 2" }));
  await user.click(await screen.findByRole("menuitemradio", { name: "Version 1" }));
  expect(await panel().findByText("First")).toBeTruthy();
  await user.click(panel().getByRole("button", { name: "Show source" }));
  expect(panel().getByText(/^# Launch plan/)).toBeTruthy();

  // A new tab lists the documents too, and each has a tab of its own.
  await user.click(panel().getByRole("button", { name: "New tab" }));
  const listed = panel().getByRole("list", { name: "Documents" });
  await user.click(within(listed).getByRole("button", { name: "Costs" }));
  expect(await panel().findByRole("cell", { name: "Rent, office" })).toBeTruthy();
  expect(
    panel()
      .getAllByRole("tab")
      .map((tab) => tab.textContent),
  ).toEqual(["Launch plan", "Costs"]);
});

it("says what was never written once the turn is over", async () => {
  const { user } = openTask([
    ...save("write_document", "1", { version: 1, pending: 1 }),
    event("task.failed", { error: "The model request failed." }),
  ]);
  await user.click(
    await screen.findByRole("button", { name: /Launch plan ?plan\.md · Unfinished/ }),
  );
  const pending = await panel().findByText("Three goals");
  expect(pending.className).not.toContain("shimmer");
  expect(pending.parentElement!.textContent).toBe("Not written: Three goals");
});

it("places documents after the work that wrote them and keeps later entries live", () => {
  const events = [
    ...save("write_document", "1", { version: 1, pending: 1 }),
    event("agent.message", { messageId: "m", text: "Looking further.", note: true }),
    start("read_file", "2", {}, "Read a.ts"),
  ];
  const items = buildTimeline(events);
  const { entries, liveFrom } = threadEntries(items, true);
  expect(entries.map((entry) => entry.kind)).toEqual(["tools", "documents", "message", "tools"]);
  expect(liveFrom).toBe(0);
  expect(knownDocuments(items)).toEqual([{ ...PLAN, version: 1, pending: 1, saved: 2 }]);
  const tools = items.filter((item): item is ToolItem => item.kind === "tool");
  expect(toolLabel(tools.slice(0, 1), true)).toBe("Writing plan.md");
  expect(toolLabel(tools.slice(0, 1), false)).toBe("Wrote plan.md");
  // A refused save names no document.
  const refused = buildTimeline([
    start("write_document", "1", {}),
    finish("write_document", "1", { isError: true, document: { ...PLAN, version: 1 } }),
  ]);
  expect(knownDocuments(refused)).toEqual([]);
});

it("runs a page only inside two frames that can reach nothing", () => {
  const outer = new DOMParser().parseFromString(
    pageFrame(`<h1 title="a &amp; b">Hi</h1></iframe><script>parent.x=1</script>`),
    "text/html",
  );
  const policy = outer.querySelector("meta")!.content;
  for (const rule of ["default-src 'none'", "frame-src 'none'", "form-action 'none'"])
    expect(policy).toContain(rule);
  // What the page says cannot close the frame it is in.
  expect(outer.querySelectorAll("script")).toHaveLength(0);
  const frame = outer.querySelector("iframe")!;
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.getAttribute("srcdoc")).toContain(`<h1 title="a &amp; b">Hi</h1></iframe>`);
  expect(drawingUrl('<svg onload="x()">#</svg>')).toBe(
    "data:image/svg+xml;charset=utf-8,%3Csvg%20onload%3D%22x()%22%3E%23%3C%2Fsvg%3E",
  );
});

it("reads quoted cells, line breaks and blank lines of a table", () => {
  expect(csvRows('\uFEFFa,b\r\n"x, ""y""","1\n2"\n\n,\n3')).toEqual([
    ["a", "b"],
    ['x, "y"', "1\n2"],
    ["", ""],
    ["3"],
  ]);
  expect(csvRows("")).toEqual([]);
});

const RICH = `# Plan & "costs"

Text with **bold**, \`code\` and a [link](https://example.com/?a=1&b=2), not [this](javascript:alert(1)).
Same paragraph.

<!-- pending: Not in the file -->

3. Third
   - Nested
4. Fourth

- [x] Done

| Item | Cost |
| :--- | ---: |
| Rent | 5 |

\`\`\`
a < b
\`\`\`

![Chart](https://example.com/c.png)`;

it("makes a Word file with the document's structure", () => {
  const files = unzipSync(wordFile("Plan <1>", RICH));
  const parts = Object.fromEntries(
    Object.entries(files).map(([name, bytes]) => [name, strFromU8(bytes)]),
  );
  for (const [name, text] of Object.entries(parts))
    expect(
      new DOMParser().parseFromString(text, "application/xml").querySelector("parsererror"),
      name,
    ).toBeNull();
  const body = parts["word/document.xml"]!;
  expect(body).toContain('<w:pStyle w:val="Heading1"/>');
  expect(body).toContain("Plan &amp; &quot;costs&quot;");
  expect(body).toContain("a &lt; b");
  expect(body.match(/<w:tr>/g)).toHaveLength(2);
  expect(body).toContain("☒ ");
  expect(body).not.toContain("pending");
  // A numbered list starts where it says, and its nested list is one level in.
  expect(parts["word/numbering.xml"]).toContain('<w:startOverride w:val="3"/>');
  expect(body).toContain('<w:ilvl w:val="1"/><w:numId w:val="1"/>');
  const links = parts["word/_rels/document.xml.rels"]!;
  expect(links).toContain('Target="https://example.com/?a=1&amp;b=2" TargetMode="External"');
  expect(links).toContain("https://example.com/c.png");
  expect(links).not.toContain("javascript:");
});

it("prints a page that holds no scripts, comments or pictures", () => {
  const page = printablePage("Plan", RICH + "\n\n<script>alert(1)</script>");
  expect(page).toContain("<title>Plan</title>");
  expect(page).toContain("default-src &#x27;none&#x27;");
  expect(page).toContain('<a href="https://example.com/c.png">Chart</a>');
  expect(page).not.toMatch(/<script|<img|pending/);
});

it("downloads a finished document under its own name", async () => {
  contents[PLAN.id] = ["# Launch plan"];
  const saved: { name: string; type: string }[] = [];
  let type = "";
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: (blob: Blob) => ((type = blob.type), "blob:x"),
      revokeObjectURL: () => {},
    }),
  );
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push({ name: this.download, type });
  });
  const { user } = openTask([...save("write_document", "1", { version: 1 }), completed()]);
  const cards = await screen.findAllByRole("button", { name: /Launch plan ?plan\.md/ });
  await user.click(cards[0]!);
  for (const name of ["Markdown (.md)", "Word (.docx)"]) {
    await user.click(await panel().findByRole("button", { name: "Download document" }));
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual([
      "Word (.docx)",
      "PDF",
      "Markdown (.md)",
    ]);
    await user.click(screen.getByRole("menuitem", { name }));
  }
  await waitFor(() => expect(saved).toHaveLength(2));
  expect(saved).toEqual([
    { name: "plan.md", type: "text/markdown;charset=utf-8" },
    { name: "plan.docx", type: expect.stringContaining("wordprocessingml.document") as unknown },
  ]);
  click.mockRestore();
});

it("copies a Markdown document as it reads, and its source from the source view", async () => {
  contents[PLAN.id] = [
    "# Launch plan\n\nShip **soon**.\n\n- one\n\n<!-- pending: Costs -->\n\n| a | b |\n| - | - |\n| 1 | 2 |",
  ];
  const { user } = openTask([...save("write_document", "1", { version: 1 }), completed()]);
  await user.click((await screen.findAllByRole("button", { name: /Launch plan ?plan\.md/ }))[0]!);
  await panel().findByRole("heading", { name: "Launch plan" });
  let copied: Record<string, Blob> = {};
  vi.stubGlobal(
    "ClipboardItem",
    class {
      constructor(data: Record<string, Blob>) {
        copied = data;
      }
    },
  );
  vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const read = (type: string) =>
    new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.readAsText(copied[type]!);
    });
  await user.click(panel().getByRole("button", { name: "Copy document" }));
  const html = await read("text/html");
  expect(html).toContain("<h1>Launch plan</h1>");
  expect(html).toContain("<strong>soon</strong>");
  expect(html).toContain("<td>1</td>");
  expect(html).not.toContain("pending");
  expect(await read("text/plain")).toBe("Launch plan\n\nShip soon.\n\n• one\n\na\tb\n1\t2");

  await user.click(panel().getByRole("button", { name: "Show source" }));
  await user.click(panel().getByRole("button", { name: "Copy document" }));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(contents[PLAN.id]![0]);
});

it("colors code by its file's extension and never changes its text", () => {
  const colored = (name: string, content: string) => {
    const { container } = render(<Code name={name} content={content} />);
    expect(container.textContent).toBe(content);
    return (text: string) =>
      [...container.querySelectorAll("span")].find((part) => part.textContent === text)?.className;
  };
  const sql = colored(
    "report.sql",
    "-- Totals\nSELECT id FROM orders WHERE state = 'paid' LIMIT 10;",
  );
  expect(sql("-- Totals")).toBe("text-muted-foreground italic");
  expect(sql("SELECT")).toBe("text-info");
  expect(sql("'paid'")).toBe("text-positive");
  expect(sql("10")).toBe("text-warning");
  expect(colored("clean.PY", "def run():\n    return None\n")("def")).toBe("text-info");
  expect(colored("a.js", "const a = `x ${b} y`;")("${b}")).toBe("text-foreground");
  // What is written in a file stays text.
  expect(colored("page.html", "<img src=x onerror=alert(1)>")("img")).toBe("text-info");
  expect(document.querySelector("img")).toBeNull();
  // No grammar, and too long to color without a wait.
  expect(colored("notes.xyz", "const a = 1;")("const")).toBeUndefined();
  expect(colored("long.js", "const a = 1;\n".repeat(8000))("const")).toBeUndefined();
});
