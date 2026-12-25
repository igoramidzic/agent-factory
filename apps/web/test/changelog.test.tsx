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
import { ChangelogButton, ChangelogDialog } from "../src/components/changelog";
import { useChangelog } from "../src/hooks/use-changelog";
import { renderPage } from "./render";

const KEY = changelogKey("", "pat@example.com");
const ALL = CHANGELOG.map(({ id }) => id);
const [latest, second] = CHANGELOG as [ChangelogEntry, ChangelogEntry];

function Changes({ onAction }: { onAction: (to: string) => void }) {
  const changelog = useChangelog();
  return (
    <>
      <ChangelogButton changelog={changelog} />
      <ChangelogDialog changelog={changelog} onAction={onAction} />
    </>
  );
}

function setup() {
  const onAction = vi.fn();
  renderPage(<Changes onAction={onAction} />, {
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

const trigger = () => screen.getByRole("button", { name: /^What’s new/ });
const panel = () => screen.findByRole("dialog", { name: "What’s new" });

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
  await user.click(trigger());
  const article = within(await panel()).getByRole("article", { name: note.title });
  expect(article.textContent).not.toMatch(/shorten|shorter/i);
  within(article).getByText("Pending");
});

it("counts unread changes and only opens when asked", async () => {
  writeSeen(KEY, []);
  const { user } = setup();
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(screen.getByRole("button", { name: `What’s new, ${ALL.length} unread` }));
  await panel();
  expect(readSeen(KEY)).toEqual(ALL);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "What’s new" }));
});

it("labels features, improvements and bug fixes before opening an entry", async () => {
  const fix = CHANGELOG.find((entry) => entry.kind === "fixed")!;
  writeSeen(
    KEY,
    ALL.filter((id) => id !== fix.id),
  );
  const { user } = setup();
  await user.click(trigger());
  const dialog = within(await panel());
  dialog.getByRole("img", { name: "Bug fix" });
  await user.click(dialog.getByRole("button", { name: "All updates" }));
  for (const label of ["Feature", "Improvement", "Bug fix"]) {
    const icons = dialog.getAllByRole("img", { name: label });
    expect(icons[0]?.getAttribute("title")).toBe(label);
    expect(dialog.queryByText(label)).toBeNull();
  }
});

it("opens straight to a single new change", async () => {
  writeSeen(KEY, ALL.slice(1));
  const { user } = setup();
  await user.click(screen.getByRole("button", { name: "What’s new, 1 unread" }));
  within(await panel()).getByRole("article", { name: latest.title });
  expect(readSeen(KEY)).toHaveLength(ALL.length);
});

it("counts nothing for someone who has just arrived", () => {
  setup();
  screen.getByRole("button", { name: "What’s new" });
  expect(readSeen(KEY)).toEqual(ALL);
});

it("reads entries in the dialog, expands, and steps back with Escape", async () => {
  writeSeen(KEY, []);
  const { user } = setup();
  await user.click(trigger());
  const dialog = within(await panel());
  expect(dialog.getAllByText("Unread")).toHaveLength(ALL.length);
  await user.click(dialog.getByRole("button", { name: new RegExp(latest.title) }));
  dialog.getByRole("article", { name: latest.title });
  await user.click(dialog.getByRole("button", { name: "Older" }));
  dialog.getByRole("article", { name: second.title });

  await user.click(dialog.getByRole("button", { name: "Expand" }));
  const full = within(await panel());
  // The list and the entry are side by side.
  full.getByRole("article", { name: second.title });
  expect(full.getAllByText("Unread")).toHaveLength(ALL.length - 2);
  await user.keyboard("{Escape}");
  const back = within(await panel());
  back.getByRole("button", { name: "Expand" });
  await user.click(back.getByRole("button", { name: "All updates" }));
  expect(back.queryByRole("article")).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("closes before following an entry's button", async () => {
  writeSeen(KEY, []);
  const { user, onAction } = setup();
  await user.click(trigger());
  const entry = CHANGELOG.find(({ action }) => action?.to === "palette")!;
  await user.click(within(await panel()).getByRole("button", { name: new RegExp(entry.title) }));
  await user.click(screen.getByRole("button", { name: entry.action!.label }));
  await waitFor(() => expect(onAction).toHaveBeenCalledExactlyOnceWith("palette"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("clears the count when it is read in another tab", () => {
  writeSeen(KEY, []);
  setup();
  screen.getByRole("button", { name: `What’s new, ${ALL.length} unread` });
  writeSeen(KEY, ALL);
  act(() => void window.dispatchEvent(new StorageEvent("storage", { key: KEY })));
  screen.getByRole("button", { name: "What’s new" });
});

it("treats damaged storage as nothing seen", () => {
  localStorage.setItem(KEY, "{oops");
  expect(readSeen(KEY)).toBeNull();
});
