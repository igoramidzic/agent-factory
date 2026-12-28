// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { Artifact, DocumentContent } from "@af/core/api-contract";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { ArtifactPage, ArtifactsPage } from "../src/pages/artifacts";
import { renderPage } from "./render";

const HOUR = 3_600_000;
function artifact(name: string, title: string, more: Partial<Artifact> = {}): Artifact {
  const at = new Date(Date.now() - 2 * HOUR).toISOString();
  return {
    id: crypto.randomUUID(),
    name,
    title,
    version: 1,
    createdAt: at,
    updatedAt: at,
    chat: { id: crypto.randomUUID(), title: "Plan the launch", archived: false },
    ...more,
  };
}
const plan = artifact("plan.md", "Launch plan", { version: 2 });
const costs = artifact("costs.csv", "Costs");
const demo = artifact("demo.html", "Demo page");
const flow = artifact("flow.diagram", "Sign-in flow");
const logo = artifact("logo.svg", "Logo");
const query = artifact("query.sql", "Totals query");
const ALL = [plan, costs, demo, flow, logo, query];
const TEXTS: Record<string, string> = {
  [plan.id]: "# Goals\n\nFive hundred teams.",
  [costs.id]: "Item,Cost\nRent,5",
  [demo.id]: "<h1>Hello</h1><script>alert(1)</script>",
  [flow.id]: JSON.stringify({
    parts: [
      { id: "web", label: "Web app", kind: "client" },
      { id: "api", label: "The API", kind: "service" },
    ],
    links: [{ from: "web", to: "api" }],
  }),
  [logo.id]: "<svg xmlns='http://www.w3.org/2000/svg'/>",
  [query.id]: "SELECT sum(cost)",
};

/** Everything observed, to be scrolled to by a test. */
let observed: { element: Element; seen: () => void }[] = [];
beforeEach(() => {
  observed = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly report: (entries: unknown[]) => void) {}
      observe(element: Element) {
        observed.push({ element, seen: () => this.report([{ isIntersecting: true }]) });
      }
      disconnect() {}
    },
  );
});
const scrollTo = (element: Element) =>
  act(async () => observed.findLast((entry) => element.contains(entry.element))!.seen());

function Where() {
  const { pathname, search } = useLocation();
  return <output aria-label="Location">{pathname + search}</output>;
}
const where = () => screen.getByRole("status", { name: "Location" }).textContent;

function setup(route = "/artifacts", client: Partial<AgentFactoryClient> = {}) {
  const artifacts = vi.fn<AgentFactoryClient["artifacts"]>(async ({ kind, search = "" } = {}) => ({
    artifacts: ALL.filter(
      ({ name, title }) =>
        (!kind || (kind === "diagram" && name.endsWith(".diagram"))) &&
        title.toLowerCase().includes(search.toLowerCase()),
    ),
    nextCursor: null,
  }));
  const document = vi.fn<AgentFactoryClient["document"]>(async (_, id, version = 1) => {
    const { name, title } = ALL.find((item) => item.id === id)!;
    const versions: DocumentContent["versions"] = [{ version: 1, createdAt: plan.createdAt }];
    return { id, name, title, version, content: `${TEXTS[id]}`, versions };
  });
  renderPage(
    <>
      <Where />
      <Routes>
        <Route path="artifacts" element={<ArtifactsPage />} />
        <Route path="artifacts/:id" element={<ArtifactPage />} />
        <Route path="*" element={null} />
      </Routes>
    </>,
    {
      path: "*",
      route,
      client: {
        artifacts,
        artifact: async (id) => ALL.find((item) => item.id === id)!,
        document,
        ...client,
      },
    },
  );
  return { user: userEvent.setup(), artifacts, document };
}
const entries = () => within(screen.getByRole("list", { name: "Artifacts" })).getAllByRole("link");
const titles = () => entries().map((link) => link.textContent);
const card = (title: string) => screen.getByRole("link", { name: title }).closest("li")!;

it("shows each artifact as a card, and reads it for its picture only once it is near", async () => {
  const { document } = setup();
  await screen.findByRole("heading", { level: 1, name: "Artifacts" });
  expect(titles()).toEqual(ALL.map(({ title }) => title));
  expect(card("Launch plan").textContent).toContain("Document · 2h ago · Plan the launch");
  expect(document).not.toHaveBeenCalled();

  await scrollTo(card("Launch plan"));
  await waitFor(() => expect(card("Launch plan").textContent).toContain("Five hundred teams."));
  expect(document.mock.calls).toEqual([[plan.chat.id, plan.id, 2]]);
  await scrollTo(card("Costs"));
  await waitFor(() => expect(card("Costs").textContent).toContain("Rent"));
  await scrollTo(card("Totals query"));
  await waitFor(() => expect(card("Totals query").textContent).toContain("SELECT sum(cost)"));
  await scrollTo(card("Sign-in flow"));
  await waitFor(() => expect(card("Sign-in flow").textContent).toContain("The API"));
  await scrollTo(card("Logo"));
  await waitFor(() => expect(card("Logo").querySelector("img")?.src).toMatch(/^data:image\/svg/));
  // A page in a card may do nothing, not even run its scripts.
  await scrollTo(card("Demo page"));
  await waitFor(() =>
    expect(card("Demo page").querySelector("iframe")?.getAttribute("sandbox")).toBe(""),
  );
  // What is in a picture cannot be reached: the card has one link.
  expect(card("Launch plan").querySelector("[inert]")?.textContent).toContain("Goals");
});

it("searches, filters by type and remembers the list view", async () => {
  const { user, artifacts } = setup();
  await user.type(await screen.findByRole("searchbox", { name: "Search artifacts" }), "plan");
  await waitFor(() => expect(titles()).toEqual(["Launch plan"]));
  expect(artifacts).toHaveBeenLastCalledWith({ kind: undefined, search: "plan" });
  // What is searched for is content, so it stays out of the address.
  expect(where()).toBe("/artifacts");
  await user.type(screen.getByRole("searchbox"), "s for nothing");
  await screen.findByText("No matching artifacts.");
  await user.clear(screen.getByRole("searchbox"));

  await user.click(screen.getByRole("button", { name: "All types" }));
  await user.click(await screen.findByRole("menuitemradio", { name: "Diagrams" }));
  await waitFor(() => expect(titles()).toEqual(["Sign-in flow"]));
  expect(where()).toBe("/artifacts?type=diagram");

  await user.click(screen.getByRole("button", { name: "Show as a list" }));
  expect(card("Sign-in flow").textContent).toBe("Sign-in flow, DiagramPlan the launch2h ago");
  expect(localStorage.getItem("agent-factory.artifacts-view")).toBe("list");

  // Back from one, the list is as it was left.
  await user.click(screen.getByRole("link", { name: "Sign-in flow" }));
  await user.click(await screen.findByRole("link", { name: "Back to artifacts" }));
  expect(where()).toBe("/artifacts?type=diagram");
  await waitFor(() => expect(titles()).toEqual(["Sign-in flow"]));
  expect(screen.getByRole("button", { name: "Show as a list" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
});

it("goes on to older artifacts at the end of the list, each shown once", async () => {
  const artifacts = vi.fn<AgentFactoryClient["artifacts"]>(async ({ cursor } = {}) =>
    cursor
      ? { artifacts: [plan, costs], nextCursor: null }
      : { artifacts: [demo, plan], nextCursor: "older" },
  );
  setup("/artifacts", { artifacts });
  await waitFor(() => expect(titles()).toEqual(["Demo page", "Launch plan"]));
  await act(async () => observed.findLast(({ element }) => !element.closest("li"))!.seen());
  await waitFor(() => expect(titles()).toEqual(["Demo page", "Launch plan", "Costs"]));
  expect(artifacts).toHaveBeenLastCalledWith({ kind: undefined, cursor: "older" });
});

it("says what artifacts are until there is one", async () => {
  setup("/artifacts", { artifacts: async () => ({ artifacts: [], nextCursor: null }) });
  await screen.findByText("No artifacts yet");
  expect(screen.getByRole("link", { name: "New chat" }).getAttribute("href")).toBe("/");
  expect(screen.queryByRole("searchbox")).toBeNull();
});

it("offers another try when the list does not load", async () => {
  const artifacts = vi
    .fn<AgentFactoryClient["artifacts"]>()
    .mockRejectedValueOnce(new Error("The database is away."))
    .mockResolvedValue({ artifacts: [plan], nextCursor: null });
  const { user } = setup("/artifacts", { artifacts });
  expect((await screen.findByRole("alert")).textContent).toBe("The database is away.");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(titles()).toEqual(["Launch plan"]));
});

it("opens one with its versions and the way to its chat", async () => {
  const { user, document } = setup("/artifacts/" + plan.id);
  await screen.findByRole("heading", { level: 1, name: "Launch plan" });
  await screen.findByText("Five hundred teams.");
  expect(screen.getByRole("link", { name: "Open chat" }).getAttribute("href")).toBe(
    "/c/" + plan.chat.id,
  );
  await user.click(screen.getByRole("button", { name: "Version 2" }));
  await user.click(await screen.findByRole("menuitemradio", { name: "Version 1" }));
  await waitFor(() => expect(document).toHaveBeenLastCalledWith(plan.chat.id, plan.id, 1));
  screen.getByRole("button", { name: "Download document" });
});

it("opens the chat that started the sub-agent that wrote it", async () => {
  const parentId = crypto.randomUUID();
  const agent = { parentId, name: "Researcher", ordinal: 0 };
  const written = { ...plan, chat: { ...plan.chat, agent } };
  setup("/artifacts/" + plan.id, { artifact: async () => written });
  expect((await screen.findByRole("link", { name: "Open chat" })).getAttribute("href")).toMatch(
    new RegExp(`^/c/${parentId}\\?.*${plan.chat.id}`),
  );
});

it("still shows what an archived chat wrote", async () => {
  const archived = { ...plan, chat: { ...plan.chat, archived: true } };
  setup("/artifacts/" + plan.id, { artifact: async () => archived });
  await screen.findByText("From an archived chat “Plan the launch”");
  await screen.findByText("Five hundred teams.");
  expect(screen.queryByRole("link", { name: "Open chat" })).toBeNull();
});

it("says so when an artifact is gone", async () => {
  setup("/artifacts/" + plan.id, {
    artifact: async () => {
      throw new ApiError(404, "not_found", "No such document.");
    },
  });
  expect((await screen.findByRole("alert")).textContent).toContain("doesn’t exist");
  expect(screen.getByRole("link", { name: "Artifacts" }).getAttribute("href")).toBe("/artifacts");
});
