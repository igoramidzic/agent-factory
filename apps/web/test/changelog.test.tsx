// @vitest-environment jsdom
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SearchIcon } from "lucide-react";
import { expect, it, vi } from "vitest";
import {
  CHANGELOG,
  changelogKey,
  readSeen,
  sortEntries,
  writeSeen,
  type ChangelogEntry,
} from "../src/changelog";
import { ChangelogCorner } from "../src/components/changelog";
import { useChangelog } from "../src/hooks/use-changelog";
import { renderPage } from "./render";

const KEY = changelogKey("", "pat@example.com");
const ALL = CHANGELOG.map(({ id }) => id);
const [latest, second] = CHANGELOG as [ChangelogEntry, ChangelogEntry];

function Corner({ onAction }: { onAction: (to: string) => void }) {
  return <ChangelogCorner changelog={useChangelog()} onAction={onAction} />;
}

function setup({ route = "/containers" } = {}) {
  const onAction = vi.fn();
  renderPage(<Corner onAction={onAction} />, {
    path: "*",
    route,
    session: {
      user: {
        id: "me",
        displayName: "Pat",
        email: "pat@example.com",
        isAdmin: false,
      },
    },
  });
  return { user: userEvent.setup(), onAction };
}

const preview = () => screen.queryByRole("region", { name: "New in Boxes" });
const panel = () => screen.findByRole("region", { name: "What’s new" });

it.each(CHANGELOG)("$id is fit to publish", async ({ id, date, title, summary, points, Demo }) => {
  expect(id).toMatch(/^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/);
  expect(new Date(date).toISOString().slice(0, 10)).toBe(date);
  expect(title.length).toBeLessThanOrEqual(50);
  expect(summary.length).toBeLessThanOrEqual(100);
  expect(points.length).toBeGreaterThan(0);
  expect(points.length).toBeLessThanOrEqual(3);
  if (!Demo) return;
  // Any request fails the render helper's client, so a demo has to stand on its own.
  const { container } = renderPage(<Demo />);
  const user = userEvent.setup();
  for (const button of within(container).queryAllByRole("button")) await user.click(button);
  expect(container.textContent).not.toBe("");
});

it("lists the newest release first, including within a day", () => {
  const entry = (id: string, kind: ChangelogEntry["kind"], sequence: number): ChangelogEntry => ({
    id,
    date: id.slice(0, 10),
    kind,
    sequence,
    icon: SearchIcon,
    title: id,
    summary: "",
    points: [],
  });
  const sorted = sortEntries([
    entry("2026-01-01-old", "new", 8),
    entry("2026-01-02-b", "new", 2),
    entry("2026-01-02-a", "new", 1),
    entry("2026-01-02-c", "fixed", 3),
  ]);
  expect(sorted.map(({ id }) => id)).toEqual([
    "2026-01-02-c",
    "2026-01-02-b",
    "2026-01-02-a",
    "2026-01-01-old",
  ]);
});

it("assigns every release a distinct position within its day", () => {
  const positions = new Set<string>();
  for (const { date, sequence, id } of CHANGELOG) {
    expect(Number.isInteger(sequence) && sequence > 0, id).toBe(true);
    const position = `${date}/${sequence}`;
    expect(positions.has(position), id).toBe(false);
    positions.add(position);
  }
});

it("presents early task titles as a feature in the queue", async () => {
  const id = "2026-12-18-queued-titles";
  const note = CHANGELOG.find((entry) => entry.id === id)!;
  expect(note.kind).toBe("new");
  writeSeen(
    KEY,
    ALL.filter((other) => other !== id),
  );
  const { user } = setup();
  await user.click(screen.getByRole("button", { name: /See what’s new/ }));
  const article = within(await panel()).getByRole("article", { name: note.title });
  expect(article.textContent).not.toMatch(/shorten|shorter/i);
  within(article).getByText("Pending");
});

it("previews every unseen change until it is dismissed, then stays quiet", async () => {
  writeSeen(KEY, []);
  const { user } = setup();
  expect(preview()!.textContent).toContain(`${ALL.length} fresh off the line`);
  expect(preview()!.textContent).toContain(`and ${ALL.length - 3} more`);
  await user.click(screen.getByRole("button", { name: "Dismiss" }));
  await screen.findByRole("button", { name: "What’s new" });
  expect(preview()).toBeNull();
  expect(readSeen(KEY)).toEqual(ALL);
});

it("features Jira ahead of MCP and delays its mark until the first crate opens", () => {
  const jira = CHANGELOG.find((entry) => entry.id === "2026-12-17-jira-demo")!;
  const mcp = CHANGELOG.find((entry) => entry.action?.to === "connect")!;
  writeSeen(
    KEY,
    ALL.filter((id) => id !== jira.id && id !== mcp.id),
  );
  setup();
  const corner = preview()!;
  within(corner).getByRole("heading", { name: jira.title });
  within(corner).getByRole("button", { name: new RegExp(mcp.title) });
  const belt = corner.querySelector('[class~="motion-safe:animate-ride"]')!;
  const box = belt.querySelector<SVGElement>('[class~="motion-safe:animate-unbox"]')!;
  const logo = belt.querySelector<SVGElement>('[class~="motion-safe:animate-pop"]')!;
  expect(logo.style.animationDelay).toBe("2200ms");
  expect(box.style.animationDelay).toBe("2100ms");
});

it("labels features, improvements and bug fixes before opening an entry", async () => {
  const fix = CHANGELOG.find((entry) => entry.kind === "fixed")!;
  writeSeen(
    KEY,
    ALL.filter((id) => id !== fix.id),
  );
  const { user } = setup();
  within(preview()!).getByRole("img", { name: "Bug fix" });
  await user.click(screen.getByRole("button", { name: /See what’s new/ }));
  const corner = within(await panel());
  corner.getByRole("img", { name: "Bug fix" });
  await user.click(corner.getByRole("button", { name: "All updates" }));
  for (const label of ["Feature", "Improvement", "Bug fix"]) {
    const icons = corner.getAllByRole("img", { name: label });
    expect(icons[0]?.getAttribute("title")).toBe(label);
    expect(corner.queryByText(label)).toBeNull();
  }
});

it("previews only what landed since the last visit and opens straight to it", async () => {
  writeSeen(KEY, ALL.slice(1));
  const { user } = setup();
  expect(within(preview()!).getByRole("heading").textContent).toBe(latest.title);
  expect(preview()!.textContent).not.toContain(second.title);
  await user.click(screen.getByRole("button", { name: /See what’s new/ }));
  within(await panel()).getByRole("article", { name: latest.title });
  expect(readSeen(KEY)).toHaveLength(ALL.length);
});

it("shows no preview to someone who has just arrived", () => {
  setup();
  expect(preview()).toBeNull();
  expect(readSeen(KEY)).toEqual(ALL);
});

it("counts unread changes on a task page instead of covering it", () => {
  writeSeen(KEY, []);
  setup({ route: "/c/123" });
  expect(preview()).toBeNull();
  screen.getByRole("button", { name: `What’s new, ${ALL.length} unread` });
});

it("reads entries in the corner, expands, and steps back with Escape", async () => {
  writeSeen(KEY, []);
  const { user } = setup();
  await user.click(screen.getByRole("button", { name: /See what’s new/ }));
  const corner = within(await panel());
  expect(corner.getAllByText("Unread")).toHaveLength(ALL.length);
  await user.click(corner.getByRole("button", { name: new RegExp(latest.title) }));
  corner.getByRole("article", { name: latest.title });
  await user.click(corner.getByRole("button", { name: "Older" }));
  corner.getByRole("article", { name: second.title });

  await user.click(corner.getByRole("button", { name: "Expand" }));
  const full = within(await screen.findByRole("dialog", { name: "What’s new" }));
  // The list and the entry are side by side.
  full.getByRole("article", { name: second.title });
  expect(full.getAllByText("Unread")).toHaveLength(ALL.length - 2);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  const back = within(await panel());
  await user.click(back.getByRole("button", { name: "All updates" }));
  expect(back.queryByRole("article")).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("region", { name: "What’s new" })).toBeNull());
});

it("closes before following an entry's button", async () => {
  writeSeen(KEY, []);
  const { user, onAction } = setup();
  await user.click(screen.getByRole("button", { name: /See what’s new/ }));
  const entry = CHANGELOG.find(({ action }) => action?.to === "palette")!;
  await user.click(within(await panel()).getByRole("button", { name: new RegExp(entry.title) }));
  await user.click(screen.getByRole("button", { name: entry.action!.label }));
  await waitFor(() => expect(onAction).toHaveBeenCalledExactlyOnceWith("palette"));
  expect(screen.queryByRole("region", { name: "What’s new" })).toBeNull();
});

it("follows a dismissal in another tab", () => {
  writeSeen(KEY, []);
  setup();
  expect(preview()).not.toBeNull();
  writeSeen(KEY, ALL);
  act(() => void window.dispatchEvent(new StorageEvent("storage", { key: KEY })));
  expect(preview()).toBeNull();
});

it("treats damaged storage as nothing seen", () => {
  localStorage.setItem(KEY, "{oops");
  expect(readSeen(KEY)).toBeNull();
});
