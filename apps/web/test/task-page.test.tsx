import type { TaskDetailDto } from "@af/core/api-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { TaskPage } from "../src/pages/task";

vi.mock("../src/lib/session", () => ({
  API_BASE_URL: "",
  useSession: () => ({ client: {}, user: { id: "owner" } }),
}));

function render(overrides: Partial<TaskDetailDto>) {
  const query = new QueryClient();
  query.setQueryData(["tasks", "detail", "task-id"], {
    id: "task-id",
    title: "Update docs",
    prompt: "Update docs",
    requester: null,
    mine: true,
    status: "cancelled",
    phase: "implement",
    tla: null,
    repo: null,
    repoSlug: null,
    result: null,
    error: null,
    reviewRounds: 0,
    turns: 1,
    createdAt: "2026-12-01",
    updatedAt: "2026-12-01",
    startedAt: "2026-12-01",
    finishedAt: "2026-12-01",
    pendingInput: null,
    ...overrides,
  } satisfies TaskDetailDto);
  return renderToStaticMarkup(
    <QueryClientProvider client={query}>
      <MemoryRouter initialEntries={["/tasks/task-id"]}>
        <Routes>
          <Route path="/tasks/:id" element={<TaskPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it("blocks sending only while the worker is cancelling, then allows a restart without typing", () => {
  const stopping = render({ status: "running", cancelling: true, finishedAt: null });
  expect(stopping).toMatch(/<textarea[^>]* disabled=/);
  expect(stopping).toMatch(/<textarea[^>]* disabled:bg-transparent /);
  expect(stopping).toMatch(/<textarea[^>]* dark:disabled:bg-transparent/);
  expect(stopping).not.toContain("Resume task");

  const stopped = render({ cancelling: true });
  expect(stopped).not.toMatch(/<textarea[^>]* disabled=/);
  expect(stopped).toContain("Resume task");
  expect(stopped).not.toMatch(/<button[^>]*type="submit"[^>]* disabled=/);
});

it("keeps cancelled tasks read-only for other viewers", () => {
  const html = render({ mine: false });
  expect(html).not.toContain("Resume task");
  expect(html).not.toContain("<textarea");
});

it.each(["running", "queued", "completed", "failed"] as const)(
  "still requires a message for a %s task",
  (status) => {
    const html = render({ status });
    expect(html).not.toContain("Resume task");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]* disabled=/);
  },
);
