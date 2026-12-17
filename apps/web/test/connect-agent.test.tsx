// @vitest-environment jsdom
import { createAccountClient } from "@af/client/browser";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { ConnectAgent } from "../src/components/connect-agent";
import { renderPage } from "./render";

const dialog = <ConnectAgent onClose={vi.fn()} restoreFocus={vi.fn()} />;

it("offers the Antigravity command and JSON without credentials on a local factory", async () => {
  const user = userEvent.setup();
  renderPage(dialog);
  expect(screen.getByRole("dialog", { name: "Connect Antigravity" })).toBeTruthy();
  expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
    "Command",
    "mcp_config.json",
  ]);
  await user.click(screen.getByRole("button", { name: "Copy command" }));
  expect(await navigator.clipboard.readText()).toBe(
    `agy mcp add --type http agent-factory '${location.origin}/v1/mcp'`,
  );
  await user.click(screen.getByRole("tab", { name: "mcp_config.json" }));
  await user.click(screen.getByRole("button", { name: "Copy JSON" }));
  expect(JSON.parse(await navigator.clipboard.readText())).toEqual({
    mcpServers: { "agent-factory": { serverUrl: location.origin + "/v1/mcp" } },
  });
  expect(screen.queryByText("Create token")).toBeNull();
});

it("shows a secret only at creation, keeps it out of commands, and revokes by ID", async () => {
  const user = userEvent.setup();
  const token = {
    id: "one",
    name: "Work",
    expiresAt: "2027-01-01T00:00:00.000Z",
    lastUsedAt: null,
  };
  const account = {
    ...createAccountClient({ baseUrl: "" }),
    listMcpTokens: vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([token])
      .mockResolvedValue([]),
    createMcpToken: vi
      .fn()
      .mockRejectedValueOnce(new Error("Try later"))
      .mockResolvedValue({ ...token, token: "afm_example" }),
    revokeMcpToken: vi.fn().mockResolvedValue(undefined),
  };
  renderPage(dialog, { session: { signOut: vi.fn(), account } });
  await screen.findByText("No active tokens.");
  await user.type(screen.getByLabelText("Token name"), "  Work  ");
  const create = screen.getByRole("button", { name: "Create token" });
  await user.click(create);
  expect((await screen.findByRole("alert")).textContent).toBe("Try later");
  await user.click(create);
  expect(account.createMcpToken).toHaveBeenCalledWith("Work");
  const secret = await screen.findByDisplayValue("afm_example");
  expect(secret.getAttribute("type")).toBe("password");
  await user.click(screen.getByRole("button", { name: "Show token" }));
  expect(secret.getAttribute("type")).toBe("text");
  await user.click(screen.getByRole("button", { name: "Copy token" }));
  expect(await navigator.clipboard.readText()).toBe("afm_example");
  await user.click(screen.getByRole("button", { name: "Copy command" }));
  const command = await navigator.clipboard.readText();
  expect(command).toContain(
    'agy mcp add --type http --header "Authorization: Bearer $AF_MCP_TOKEN" agent-factory',
  );
  expect(command).not.toContain("afm_example");
  await user.click(screen.getByRole("tab", { name: "mcp_config.json" }));
  expect(screen.getByRole("tabpanel").textContent).not.toContain("afm_example");
  await user.click(screen.getByRole("button", { name: "Copy JSON with token" }));
  expect(JSON.parse(await navigator.clipboard.readText())).toEqual({
    mcpServers: {
      "agent-factory": {
        serverUrl: location.origin + "/v1/mcp",
        headers: { Authorization: "Bearer afm_example" },
      },
    },
  });
  await user.click(screen.getByRole("button", { name: "Revoke Work" }));
  expect(account.revokeMcpToken).toHaveBeenCalledWith("one");
  await screen.findByText("No active tokens.");
  expect(screen.queryByDisplayValue("afm_example")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Copy JSON template" }));
  expect(await navigator.clipboard.readText()).toContain("Bearer <MCP_TOKEN>");
});

it("can retry listing named credentials without ever fetching their secrets", async () => {
  const user = userEvent.setup();
  const account = {
    ...createAccountClient({ baseUrl: "" }),
    listMcpTokens: vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue([
        {
          id: "old",
          name: "Desktop",
          expiresAt: "2027-01-01T00:00:00.000Z",
          lastUsedAt: "2026-12-10T00:00:00.000Z",
        },
      ]),
  };
  renderPage(dialog, { session: { signOut: vi.fn(), account } });
  await user.click(await screen.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.getByText(/Last used/)).toBeTruthy());
  expect(screen.queryByText("Copy token")).toBeNull();
});
