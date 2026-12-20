// @vitest-environment jsdom
import { createAccountClient } from "@af/client/browser";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { TokenHeatmap } from "../src/components/token-heatmap";
import { renderPage } from "./render";

it("shows local totals through today and supports mouse and keyboard inspection", async () => {
  const user = userEvent.setup();
  const now = new Date();
  const day = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
  const account = {
    ...createAccountClient({ baseUrl: "" }),
    tokenUsage: async () => [{ day, tokens: 12345 }],
  };
  renderPage(<TokenHeatmap />, { session: { account } });
  const chart = within(screen.getByRole("figure"));
  await chart.findByText(/12,345 tokens/);
  const cells = chart.getAllByRole("button");
  expect(cells).toHaveLength(176 + now.getDay());
  expect(cells.at(-1)?.className).toContain("bg-positive");
  expect(chart.queryByText(/Daily token usage|Less|More/)).toBeNull();
  expect(cells.at(-1)?.classList.contains("outline")).toBe(false);
  await user.hover(cells[0]!);
  expect(cells[0]?.classList.contains("outline")).toBe(true);
  expect(chart.getByText(/· 0 tokens/)).toBeTruthy();
  await user.unhover(cells[0]!);
  await user.tab();
  expect(document.activeElement).toBe(cells.at(-1));
  await user.keyboard("{ArrowLeft}");
  expect(document.activeElement).toBe(cells.at(-8));
  expect(chart.getByText(/· 0 tokens/)).toBeTruthy();
});

it("retries failed requests and distinguishes an empty history", async () => {
  const tokenUsage = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue([]);
  renderPage(<TokenHeatmap />, {
    session: { account: { ...createAccountClient({ baseUrl: "" }), tokenUsage } },
  });
  expect(screen.getByText("Loading usage…")).toBeTruthy();
  await userEvent.click(await screen.findByRole("button", { name: /Retry/ }));
  expect(await screen.findByText(/· 0 tokens/)).toBeTruthy();
});
