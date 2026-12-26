import type { TaskDetailDto } from "@af/core/api-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { TaskPage } from "../src/pages/task";
import { taskDetail } from "./task-detail";

vi.mock("../src/lib/session", () => ({
  API_BASE_URL: "",
  useSession: () => ({ client: {}, user: { id: "owner" } }),
}));

function render(overrides: Partial<TaskDetailDto>) {
  const query = new QueryClient();
  query.setQueryData(["tasks", "detail", "task-id"], taskDetail(overrides));
  return renderToStaticMarkup(
    <QueryClientProvider client={query}>
      <MemoryRouter initialEntries={["/c/task-id"]}>
        <Routes>
          <Route path="/c/:id" element={<TaskPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it("blocks sending only while a chat is being stopped, then allows a restart without typing", () => {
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

it.each(["running", "queued"] as const)("offers Stop instead of Send for a %s chat", (status) => {
  const html = render({ status });
  expect(html).toContain('aria-label="Stop task"');
  expect(html).not.toContain('aria-label="Send"');
});

it.each(["completed", "failed"] as const)("still requires a message for a %s chat", (status) => {
  const html = render({ status });
  expect(html).not.toContain("Resume task");
  expect(html).toMatch(/<button[^>]*type="submit"[^>]* disabled=/);
});

it.each(["completed", "failed", "cancelled"] as const)(
  "only shows a %s task from before chats, and offers a new chat",
  (status) => {
    const html = render({ status, workflow: undefined, historyOnly: true });
    expect(html).toMatch(/This task is read-only\..*<a [^>]*href="\/"[^>]*>Start a new chat<\/a>/);
    expect(html).not.toMatch(/<textarea|Resume task|Stop task|aria-label="Send"/);
  },
);
