// @vitest-environment jsdom
import { ApiError } from "@af/client/browser";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { AppShell } from "../src/components/app-shell";
import { draftKey, saveDraft } from "../src/lib/drafts";
import { API_BASE_URL } from "../src/lib/session";
import { readProgress, STEPS, tourKey } from "../src/lib/task-tour";
import { PracticePage } from "../src/pages/practice";
import { TasksPage } from "../src/pages/tasks";
import { renderPage } from "./render";

it("completes onboarding without creating a real task or overwriting a saved draft", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  Object.assign(Element.prototype, { scrollTo() {}, animate: () => ({ cancel() {} }) });
  const user = userEvent.setup();
  const account = {
    id: "new",
    email: "new@example.org",
    displayName: "Alex",
    isAdmin: false,
    onboardingCompleted: false,
  };
  const key = tourKey(API_BASE_URL, account.email);
  saveDraft(draftKey(API_BASE_URL, account.id), { text: "Unsent request", repo: null });
  const createTask = vi.fn();
  const completeOnboarding = vi.fn().mockResolvedValue(undefined);
  renderPage(
    <Routes>
      <Route element={<AppShell />}>
        <Route path="tasks" element={<TasksPage />} />
        <Route path="tasks/practice" element={<PracticePage />} />
      </Route>
    </Routes>,
    {
      path: "*",
      route: "/tasks",
      session: { user: account, suggestionsAvailable: false },
      client: {
        createTask,
        completeOnboarding,
        async *streamTaskUpdates() {
          yield { kind: "sync" };
        },
        listTasks: async () => ({ tasks: [] }),
        catalog: async () => ({ tlas: [] }),
        gitlabStatus: async () => {
          throw new ApiError(404, "unavailable", "Unavailable");
        },
      },
    },
  );
  await user.click(screen.getByRole("textbox", { name: "Describe a task" }));
  await user.click(await screen.findByRole("button", { name: "Choose repository" }));
  await user.click(await screen.findByRole("button", { name: /practice\/storefront/ }));
  await user.click(screen.getByRole("button", { name: "Start task" }));

  // Each page change includes a pause before its first card appears.
  for (const step of STEPS.filter((step) => !step.manual)) {
    const card = await screen.findByRole("dialog", { name: step.title }, { timeout: 3000 });
    if (step.id === "code") await screen.findByText(/Escape now clears the field/);
    if (step.id === "review") await screen.findByText(/The change is small and focused/);
    if (step.id === "result") {
      expect(
        screen.getByRole("link", { name: "View merge request !42" }).getAttribute("href"),
      ).toContain("gitlab.example/");
    }
    await user.click(within(card).getByRole("button", { name: step.next ?? "Next" }));
  }
  await waitFor(() => expect(completeOnboarding).toHaveBeenCalledTimes(1));
  expect(readProgress(key)).toBe("done");
  expect(createTask).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox", { name: "Describe a task" })).toHaveProperty(
    "value",
    "Unsent request",
  );
}, 12000);
