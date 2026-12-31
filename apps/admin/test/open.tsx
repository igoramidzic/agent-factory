import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, onTestFinished, vi } from "vitest";
import { App } from "../src/web/app";
import { resetFolds } from "../src/web/lib/folds";
import * as answers from "./answers";
import { latestChats } from "./chat-answers";
import { latestReviews } from "./evaluation-answers";

// jsdom has no layout and no pointer capture. The controls of Radix ask for both.
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  Object.assign(Element.prototype, {
    scrollIntoView() {},
    scrollBy() {},
    setPointerCapture() {},
    releasePointerCapture() {},
    hasPointerCapture: () => false,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  resetFolds();
});

interface Asked {
  path: string;
  query: Record<string, string>;
  /** Of what was sent. Undefined: it only read. */
  body?: unknown;
}
/** What the server says to a path, or what it makes of each question. */
type Answers = Record<string, object | null | ((asked: Asked) => object | null)>;

/** The server refuses, or cannot answer. */
export class Failure {
  constructor(
    readonly status: number,
    readonly body: { message: string; area?: string; problem?: string },
  ) {}
}
/** Nobody listens any more. */
export const silence = () => {
  throw new TypeError("fetch failed");
};

/** Somebody returns to the window a little later, and the page asks again for what it shows. */
export async function comeBack() {
  vi.setSystemTime(Date.now() + 5000);
  onTestFinished(() => void vi.useRealTimers());
  await act(async () => void window.dispatchEvent(new Event("visibilitychange")));
}

const Address = () => {
  const { pathname, search } = useLocation();
  return <output hidden data-testid="address" data-address={pathname + search} />;
};
export const where = () => screen.getByTestId("address").dataset.address;

/** What the element says, with plain spaces. */
export const said = (element: Element) => element.textContent.replaceAll("\u00a0", " ");
/** The row of a table that a link of this name leads on from. */
export const rowOf = (name: string | RegExp) => screen.getByRole("link", { name }).closest("tr")!;
/** What is under a heading. */
export const section = (name: string | RegExp) =>
  within(screen.getByRole("heading", { name }).closest("section")!);

/** Opens the whole app at an address. All is well with the three parts unless a test says more. */
export function open(at: string, more: Answers = {}) {
  const known: Answers = {
    "/app": answers.app,
    "/overview": answers.overview(),
    // The overview has a chart of each.
    "/chats/usage": answers.usage(),
    "/reviews/usage": answers.reviewUsage(),
    "/evaluations/latest": latestReviews(),
    "/chat-evaluations/latest": latestChats(),
    ...more,
  };
  const asked: Asked[] = [];
  vi.stubGlobal("fetch", (address: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(address, "http://admin.test");
    const question: Asked = {
      path: pathname.replace("/api", ""),
      query: Object.fromEntries(searchParams),
      ...(init.method === "POST" && { body: JSON.parse(init.body as string) as unknown }),
    };
    asked.push(question);
    const key = (question.body === undefined ? "" : "POST ") + question.path;
    if (!(key in known)) throw new Error(`The test has no answer to ${key}.`);
    const given = known[key]!;
    const answer =
      typeof given === "function" ? (given as (asked: Asked) => object | null)(question) : given;
    return Promise.resolve(answer).then((answer) =>
      answer instanceof Failure
        ? Response.json(answer.body, { status: answer.status })
        : Response.json(answer),
    );
  });
  render(
    <MemoryRouter initialEntries={[at]}>
      <App />
      <Address />
    </MemoryRouter>,
  );
  return {
    user: userEvent.setup(),
    /** What was asked of a path so far. */
    asked: (path: string) => asked.filter((question) => question.path === path),
  };
}

/** What a chart says of its last day. */
export async function lastDay(user: ReturnType<typeof open>["user"], name: string) {
  const chart = screen.getByRole("group", { name });
  chart.focus();
  await user.keyboard("{End}");
  return said(within(chart).getByRole("status"));
}
