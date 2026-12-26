// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { ChatRequestDto, TaskDetailDto } from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { AppShell } from "../src/components/app-shell";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const request = (number: number, changes: Partial<ChatRequestDto> = {}): ChatRequestDto => ({
  chatId: "helpers",
  provider: "github",
  repository: "me/demo",
  number,
  title: "Request " + number,
  url: `https://github.com/me/demo/pull/${number}`,
  state: "open",
  draft: false,
  checks: null,
  additions: 1234,
  deletions: 0,
  ...changes,
});
const chat = (id: string, title: string): TaskDetailDto =>
  taskDetail({ id, title, workflow: "conversation", status: "completed" });

function page(chatRequests: AgentFactoryClient["chatRequests"]) {
  const updates: ((task: TaskDetailDto) => void)[] = [];
  renderPage(
    <Routes>
      <Route element={<AppShell />}>
        <Route path="*" element={null} />
      </Route>
    </Routes>,
    {
      path: "*",
      client: {
        async *streamTaskUpdates() {
          yield { kind: "sync" };
          while (true)
            yield {
              kind: "upsert",
              task: await new Promise<TaskDetailDto>((resolve) => updates.push(resolve)),
            };
        },
        listTasks: async () => ({ tasks: [chat("helpers", "Helpers"), chat("plain", "Plain")] }),
        projects: async () => [],
        chatRequests,
      },
    },
  );
  return { user: userEvent.setup(), update: (task: TaskDetailDto) => updates.shift()?.(task) };
}
const link = (name: RegExp) => screen.findByRole("link", { name });
const icon = () => document.querySelector("[data-slot=chat-request]");

it("marks a chat with the requests it pushed to and lists them when its mark is pointed at", async () => {
  const { user } = page(async () => ({
    requests: [
      request(22, { state: "closed" }),
      request(24, { checks: "running" }),
      request(7, { provider: "gitlab", state: "merged", additions: null, title: null }),
    ],
  }));
  const row = await link(
    /^Helpers.*pull request #22 closed, pull request #24 checks running, merge request !7 merged/,
  );
  // The open one speaks for the row, though another was pushed to last.
  expect(icon()?.getAttribute("data-request")).toBe("open");
  expect(within(row).getByText("3")).toBeTruthy();
  // Rows are lit, and hide their dot, while something in them has this state.
  expect(row.querySelector("[data-state=open]")).toBeNull();
  expect((await link(/^Plain/)).textContent).not.toMatch(/request/);
  expect(document.querySelectorAll("[data-slot=chat-request]")).toHaveLength(1);

  // Only the mark opens the list, not the rest of the row.
  await user.hover(within(row).getByText("Helpers"));
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(screen.queryByRole("list", { name: "Pull and merge requests" })).toBeNull();
  await user.hover(icon()!);
  const list = await screen.findByRole("list", { name: "Pull and merge requests" });
  const links = within(list).getAllByRole<HTMLAnchorElement>("link");
  expect(links.map((entry) => entry.href)).toEqual([
    request(22).url,
    request(24).url,
    request(7).url,
  ]);
  expect(links[1]!.textContent).toBe("Request 24Checks running·me/demo#24+1,234−0");
  expect(links[2]!.textContent).toBe("me/demo !7Merged·me/demo!7");

  // The row's own menu takes the card's place.
  await user.click(screen.getByRole("button", { name: "Options for Helpers" }));
  await screen.findByRole("menu");
  expect(screen.queryByRole("list", { name: "Pull and merge requests" })).toBeNull();
});

it.each([
  [{ state: "open", draft: true }, "open", /draft/],
  [{ state: "open", checks: "failed" }, "open", /checks failed/],
  [{ state: "open", checks: "passed" }, "open", /#1 open/],
  [{ state: null }, "unknown", /state unavailable/],
] as [Partial<ChatRequestDto>, string, RegExp][])(
  "tells %o apart",
  async (changes, state, name) => {
    page(async () => ({ requests: [request(1, changes)] }));
    await link(name);
    expect(icon()?.getAttribute("data-request")).toBe(state);
  },
);

it("looks again when a chat finishes, and shows nothing where that is not served", async () => {
  const chatRequests = vi
    .fn<AgentFactoryClient["chatRequests"]>()
    .mockRejectedValueOnce(new Error("404"))
    .mockResolvedValue({ requests: [request(5)] });
  const { update } = page(chatRequests);
  await link(/^Helpers/);
  await waitFor(() => expect(chatRequests).toHaveBeenCalledOnce());
  expect(icon()).toBeNull();
  update({ ...chat("helpers", "Helpers"), finishedAt: "2026-12-02", updatedAt: "2026-12-02" });
  await link(/^Helpers.*#5 open/);
  expect(chatRequests).toHaveBeenCalledTimes(2);
});
