// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { RunnerDto, SandboxDto } from "@af/core/api-contract";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { ContainerPage, SandboxPage } from "../src/pages/container";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const task = taskDetail({ status: "running", finishedAt: null });
const at = (seconds: number) => new Date(Date.parse(task.createdAt) + seconds * 1000).toISOString();
const usage = { cpus: 2, cpuPercent: 40, memUsedMb: 512, memLimitMb: 2048 };
const runner = {
  id: "runner-1",
  task: { ...task, step: "implement", tool: "git diff" },
  othersTask: false,
  state: "running",
  startedAt: at(0),
  seenAt: at(55),
  endedAt: null,
  cpuPeakPercent: 90,
  memPeakMb: 960,
  ...usage,
} satisfies RunnerDto;
const stopped: RunnerDto = { ...runner, id: "previous", state: "lost", endedAt: at(60) };
const sandbox = {
  id: "local-1",
  image: "agent:dev",
  task,
  createdAt: at(0),
  status: "running",
  ...usage,
} satisfies SandboxDto;
const unavailable = async () => {
  throw new ApiError(404, "not_found", "Route unavailable");
};
const runners = (entries: RunnerDto[]) => ({ runners: entries, max: 5, queued: 2, service: usage });
const sandboxes = (entries: SandboxDto[]) => ({ runtime: "podman", sandboxes: entries });

it("shows step costs and the nearest usage sample when inspecting a lost runner", async () => {
  const sample = (seconds: number, cpuPercent: number | null, memUsedMb: number) => ({
    at: at(seconds),
    taskId: task.id,
    cpuPercent,
    memUsedMb,
  });
  const logsUrl = "https://example.org/logs/previous";
  renderPage(<ContainerPage />, {
    path: "/containers/:id",
    route: "/containers/previous",
    client: {
      getRunner: async () => ({
        runner: stopped,
        tasks: [{ ...task, from: at(0), to: at(60) }],
        logsUrl,
        steps: [
          { taskId: task.id, step: "implement", at: at(5) },
          { taskId: task.id, step: "verify", at: at(40) },
        ],
        samples: [sample(5, 10, 400), sample(10, null, 450), sample(55, 90, 960)],
      }),
    },
  });
  expect((await screen.findByRole("link", { name: "Box logs" })).getAttribute("href")).toBe(
    logsUrl,
  );
  const row = within(screen.getByRole("row", { name: /Running checks/ }));
  expect(row.getByText("20s")).toBeDefined();
  expect(row.getByText("960 MB")).toBeDefined();
  expect(screen.getByText("CPU on average").nextElementSibling?.textContent).toBe("50%");
  const chart = screen.getByRole("img", { name: "CPU and memory over time" });
  vi.spyOn(chart, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 720, 200));
  fireEvent.pointerMove(chart, { clientX: 710 });
  expect(screen.getByText(/CPU 90% · memory 960 MB/).textContent).toContain("Running checks");
  fireEvent.pointerLeave(chart);
  expect(screen.queryByText(/CPU 90% · memory 960 MB/)).toBeNull();
});

it("keeps conversation messages out of a local container's logs", async () => {
  const user = userEvent.setup();
  const failure =
    "Setup command failed (exit 1): pnpm install\n" +
    "progress\n".repeat(20) +
    "Error: ERR_PNPM_IGNORED_BUILDS\nIgnored build scripts: protobufjs@7.6.6";
  const event = { taskId: task.id, createdAt: at(0) };
  renderPage(<SandboxPage />, {
    path: "/containers/local/:id",
    route: "/containers/local/local-1",
    client: {
      listSandboxes: async () => sandboxes([sandbox]),
      listEvents: async () => ({
        events: [
          { ...event, seq: 1, type: "task.log", payload: { message: "Installing tools" } },
          {
            ...event,
            seq: 2,
            type: "agent.message",
            payload: { role: "author", text: "Private discussion" },
          },
          { ...event, seq: 3, type: "task.log", payload: { message: failure } },
        ],
      }),
      async *streamEvents() {
        yield* [];
      },
    },
  });
  await screen.findByText("Installing tools");
  const toggle = screen.getByRole("button", { name: /Setup command failed \(exit 1\)/ });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await user.click(toggle);
  expect(screen.getByText(/Ignored build scripts/).textContent).toBe(failure);
  await user.keyboard("{Enter}");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(
    screen.getByRole("list", { name: "Activity" }).closest('[data-slot="card-content"]'),
  ).not.toBeNull();
  expect(screen.queryByText("Private discussion")).toBeNull();
  expect(screen.getByRole("link", { name: "View task" }).getAttribute("href")).toBe(
    `/c/${task.id}`,
  );
});

it("links a task to each runner that worked on it, preferring history over local activity", async () => {
  vi.stubGlobal("scrollTo", vi.fn());
  const user = userEvent.setup();
  const runnerHistory = vi.fn().mockResolvedValue({ runners: [runner, stopped], nextCursor: null });
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${task.id}`,
    client: {
      getTask: async () => task,
      listEvents: async () => ({ events: [] }),
      async *streamEvents() {
        yield* [];
      },
      listSandboxes: async () => sandboxes([sandbox]),
      listRunners: async () => runners([runner]),
      runnerHistory,
    },
  });
  await user.click(await screen.findByRole("button", { name: "Chat details" }));
  await user.click(await screen.findByRole("button", { name: "2 boxes" }));
  const previous = await screen.findByRole("link", { name: /Stopped responding/ });
  expect(previous.getAttribute("href")).toBe("/containers/previous");
  expect(previous.textContent).toContain("peak CPU 90%");
  expect(screen.getByRole("link", { name: /Running/ }).getAttribute("href")).toBe(
    "/containers/runner-1",
  );
  expect(runnerHistory).toHaveBeenCalledWith({ task: task.id });
});

it("shows a runner starting before the queued task's first event", async () => {
  vi.stubGlobal("scrollTo", vi.fn());
  const queued = taskDetail({ status: "queued", startedAt: null, finishedAt: null });
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${queued.id}`,
    client: {
      getTask: async () => queued,
      listEvents: async () => ({ events: [] }),
      async *streamEvents() {
        yield* [];
      },
      listRunners: async () =>
        runners([{ ...runner, state: "starting", task: { ...queued, step: null, tool: null } }]),
    },
  });
  await screen.findByText("Starting a box");
  expect(screen.queryByText("Waiting for a free box")).toBeNull();
});

it("explains when a runner has disappeared", async () => {
  renderPage(<ContainerPage />, {
    path: "/containers/:id",
    route: "/containers/retired",
    client: { getRunner: unavailable },
  });
  expect((await screen.findByRole("alert")).textContent).toContain("No such box.");
});

it.each([true, false])("only lets the owner release an idle workspace (mine=%s)", async (mine) => {
  const user = userEvent.setup();
  const warmExpiresAt = new Date(Date.now() + 120_000).toISOString();
  const releaseWorkspace = vi.fn().mockResolvedValue(taskDetail());
  const idle: RunnerDto = {
    ...runner,
    warmExpiresAt,
    task: { ...taskDetail({ mine, status: "completed" }), step: null, tool: null },
  };
  const getRunner = vi
    .fn<AgentFactoryClient["getRunner"]>()
    .mockResolvedValueOnce({
      runner: idle,
      tasks: [],
      steps: [],
      samples: [],
      logsUrl: null,
    })
    .mockResolvedValue({
      runner: stopped,
      tasks: [],
      steps: [],
      samples: [],
      logsUrl: null,
    });
  renderPage(<ContainerPage />, {
    path: "/containers/:id",
    route: "/containers/runner-1",
    client: { getRunner, releaseWorkspace },
  });
  await screen.findByText(/Idle · started/);
  const action = { name: "Release workspace" };
  if (mine) {
    await user.click(screen.getByRole("button", action));
    await waitFor(() =>
      expect(releaseWorkspace).toHaveBeenCalledExactlyOnceWith(task.id, warmExpiresAt),
    );
    await waitFor(() => expect(getRunner).toHaveBeenCalledTimes(2));
  }
  expect(screen.queryByRole("button", action)).toBeNull();
});
