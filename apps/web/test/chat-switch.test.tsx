// @vitest-environment jsdom
import type { EventDto } from "@af/core/api-contract";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Link } from "react-router";
import { ComposerDock } from "../src/components/composer-dock";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const chats = ["First", "Second"].map((name) =>
  taskDetail({
    id: crypto.randomUUID(),
    title: name + " chat",
    prompt: name + " request",
    status: "completed",
    workflow: "conversation",
  }),
);
const [first, second] = chats as [(typeof chats)[0], (typeof chats)[0]];

let endFade: () => void;
beforeEach(() => {
  // jsdom has no animations. This one ends when the test says so.
  Element.prototype.animate = vi.fn(
    () => ({ finished: new Promise<void>((resolve) => (endFade = resolve)) }) as never,
  );
  vi.stubGlobal("scrollTo", vi.fn());
});
afterEach(() => {
  delete (Element.prototype as Partial<Element>).animate;
  vi.unstubAllGlobals();
});

function openFirst({ reduced = false } = {}) {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("reduced-motion") && reduced,
    addEventListener() {},
    removeEventListener() {},
  }));
  let arrive!: () => void;
  const history = new Promise<void>((resolve) => (arrive = resolve));
  renderPage(
    <ComposerDock>
      <Link to={`/c/${second.id}`}>Go</Link>
      <TaskPage />
    </ComposerDock>,
    {
      path: "/c/:id",
      route: `/c/${first.id}`,
      client: {
        getTask: async (id) => chats.find((chat) => chat.id === id)!,
        listEvents: async (id): Promise<{ events: EventDto[] }> => {
          if (id === second.id) await history;
          return { events: [] };
        },
        async *streamEvents() {
          yield* [];
        },
      },
    },
  );
  return { arrive };
}
/** The blank a chat is behind while it is on its way. */
const blank = (text: string) => screen.getByText(text).closest(".invisible");
/** The chat being left, on its way out. */
const fading = () => document.querySelector("[inert][aria-hidden] > *");

it("fades out the chat being left, and keeps the next one blank until it is all there", async () => {
  const user = userEvent.setup();
  const { arrive } = openFirst();
  await waitFor(() => expect(blank("First request")).toBeNull());
  const box = screen.getByRole("textbox", { name: "Message the agents" });

  await user.click(screen.getByRole("link", { name: "Go" }));
  expect(fading()?.textContent).toContain("First request");
  // The chat box is carried over rather than fading with it.
  expect(fading()?.contains(box)).toBe(false);
  await screen.findByText("Second request");
  expect(blank("Second request")).not.toBeNull();
  expect(screen.getByRole("heading", { name: "Second chat" }).closest(".invisible")).not.toBeNull();
  // Said to screen readers, never seen.
  expect(screen.getByText("Loading activity…").className).toBe("sr-only");

  await act(async () => arrive());
  // It is here, but the first is still going.
  expect(blank("Second request")).not.toBeNull();
  await act(async () => endFade());
  expect(blank("Second request")).toBeNull();
  expect(fading()).toBeNull();
  expect(screen.queryByText("Loading activity…")).toBeNull();
});

it("goes straight to the next chat with reduced motion", async () => {
  const user = userEvent.setup();
  const { arrive } = openFirst({ reduced: true });
  await waitFor(() => expect(blank("First request")).toBeNull());
  await user.click(screen.getByRole("link", { name: "Go" }));
  expect(fading()).toBeNull();
  arrive();
  await waitFor(() => expect(blank("Second request")).toBeNull());
});
