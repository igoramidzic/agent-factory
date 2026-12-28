// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { PluginStatus } from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { Sidebar } from "../src/components/sidebar";
import { AppThemes } from "../src/components/themes";
import { UserMenu } from "../src/components/user-menu";
import * as redirect from "../src/lib/redirect-sign-in";
import { SettingsPage } from "../src/pages/settings";
import { renderPage } from "./render";

const available: PluginStatus = { id: "jira", configured: true, connected: false };
const site = "https://test.atlassian.net";
const connected = { ...available, connected: true, site };

function setup(client: Partial<AgentFactoryClient>, route = "/settings/plugins") {
  const user = userEvent.setup();
  renderPage(
    <AppThemes>
      <Sidebar
        open
        onClose={vi.fn()}
        collapsed={false}
        onCollapse={vi.fn()}
        folded={[]}
        sort="updated"
        onPrefs={vi.fn()}
        search={<button type="button">Search</button>}
        account={<UserMenu onChangelog={vi.fn()} />}
        hasUnread={false}
      />
      <SettingsPage />
    </AppThemes>,
    { path: "*", route, client: { catalog: vi.fn(() => new Promise<never>(() => {})), ...client } },
  );
  return user;
}

it("navigates from the account menu to settings, changes theme and opens Plugins", async () => {
  const plugins = vi.fn(async () => ({ plugins: [available] }));
  const listTasks = vi.fn(() => new Promise<never>(() => {}));
  const user = setup({ plugins, listTasks }, "/");
  screen.getByRole("navigation", { name: "Chats" });
  await user.click(screen.getByRole("button", { name: "Account" }));
  await user.click(await screen.findByRole("menuitem", { name: "Settings" }));
  // The sidebar lists the settings pages in place of the chats.
  expect(screen.queryByRole("navigation", { name: "Chats" })).toBeNull();
  const nav = screen.getByRole("navigation", { name: "Settings" });
  expect(within(nav).getByRole("link", { name: "General" }).getAttribute("aria-current")).toBe(
    "page",
  );
  screen.getByRole("heading", { level: 1, name: "General" });
  screen.getByText("pat@example.com");
  await user.click(screen.getByRole("combobox", { name: "Theme" }));
  await user.click(await screen.findByRole("option", { name: "Nord" }));
  expect(localStorage.getItem("theme")).toBe("nord");
  expect(plugins).not.toHaveBeenCalled();
  await user.click(within(nav).getByRole("link", { name: "Plugins" }));
  await screen.findByRole("heading", { name: "Jira" });
  expect(within(nav).getByRole("link", { name: "Plugins" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(within(nav).getByRole("link", { name: "General" }).hasAttribute("aria-current")).toBe(
    false,
  );
  // And back to the chats.
  await user.click(screen.getByRole("link", { name: "Back to chats" }));
  screen.getByRole("navigation", { name: "Chats" });
});

it("previews access, allows keyboard cancellation and recovers from a failed connection", async () => {
  const connectPlugin = vi.fn(async () => ({ url: "https://example.com/authorize" }));
  const user = setup(
    { plugins: async () => ({ plugins: [available] }), connectPlugin },
    "/settings/plugins?jira=error",
  );
  await screen.findByText(/Couldn’t connect Jira/);
  const connect = screen.getByRole("button", { name: "Connect" });
  await user.click(connect);
  const dialog = await screen.findByRole("dialog", { name: "Connect Jira" });
  within(dialog).getByText(/after you confirm/);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(connect));
  expect(connectPlugin).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("button", { name: "Continue to Atlassian" }));
  await screen.findByText(/Couldn’t start the Jira connection/);
  expect(connectPlugin).toHaveBeenCalledWith("jira");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("doesn’t let a callback query claim a connection or bypass missing setup", async () => {
  const connectPlugin = vi.fn();
  const user = setup(
    { plugins: async () => ({ plugins: [{ ...available, configured: false }] }), connectPlugin },
    "/settings/plugins?jira=connected",
  );
  await screen.findByText(/Setup required/);
  expect(screen.queryByText("Connected")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Details" }));
  const button = screen.getByRole("button", { name: "Continue to Atlassian" });
  expect(button.hasAttribute("disabled")).toBe(true);
  await user.click(button);
  expect(connectPlugin).not.toHaveBeenCalled();
});

it("shows the authorized site and confirms before disconnecting, even on retry", async () => {
  const plugins = vi
    .fn()
    .mockResolvedValueOnce({ plugins: [connected] })
    .mockResolvedValue({ plugins: [available] });
  const disconnectPlugin = vi
    .fn()
    .mockRejectedValueOnce(new Error("failed"))
    .mockResolvedValue({ ok: true });
  const user = setup({ plugins, disconnectPlugin }, "/settings/plugins?jira=connected");
  await screen.findByText(site);
  screen.getByText("Connected");
  expect(screen.getByRole("link", { name: "New chat" }).getAttribute("href")).toBe("/?plugin=jira");
  await user.click(screen.getByRole("button", { name: "Copy question" }));
  expect(await navigator.clipboard.readText()).toBe("What issues are assigned to me?");
  await user.click(screen.getByRole("button", { name: "Disconnect" }));
  const dialog = within(screen.getByRole("dialog", { name: "Disconnect Jira?" }));
  expect(disconnectPlugin).not.toHaveBeenCalled();
  await user.click(dialog.getByRole("button", { name: "Disconnect" }));
  await dialog.findByText(/Couldn’t disconnect Jira/);
  await user.click(dialog.getByRole("button", { name: "Disconnect" }));
  await screen.findByRole("button", { name: "Connect" });
  expect(disconnectPlugin).toHaveBeenCalledWith("jira");
  expect(screen.queryByText(site)).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("recovers after failing to load the catalog and handles an empty list", async () => {
  const plugins = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ plugins: [] });
  const user = setup({ plugins });
  screen.getByRole("status", { name: "Loading plugins" });
  await user.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByText("No plugins are available.");
});

it("connects and disconnects the shared demo board locally, refreshing its status after each change", async () => {
  const demo: PluginStatus = { ...available, demo: true };
  const plugins = vi.fn(async () => ({ plugins: [{ ...demo }] }));
  const connectPlugin = vi.fn(async () => {
    demo.connected = true;
    return { demo: true as const };
  });
  const disconnectPlugin = vi.fn(async () => {
    demo.connected = false;
    return { ok: true as const };
  });
  const user = setup({ plugins, connectPlugin, disconnectPlugin });
  await screen.findByText("Demo · CODI");
  expect(screen.getByRole("link", { name: "shared demo board" }).getAttribute("href")).toBe(
    "/jira",
  );
  await user.click(screen.getByRole("button", { name: "Connect" }));
  const consent = within(screen.getByRole("dialog", { name: "Connect Jira demo" }));
  consent.getByText(/Anyone with access to the board can see your changes/);
  expect(consent.queryByRole("button", { name: "Continue to Atlassian" })).toBeNull();
  expect(connectPlugin).not.toHaveBeenCalled();
  await user.click(consent.getByRole("button", { name: "Connect demo" }));
  await screen.findByText("Connected");
  expect(connectPlugin).toHaveBeenCalledExactlyOnceWith("jira");
  expect(screen.getByRole("link", { name: "New chat" }).getAttribute("href")).toBe("/?plugin=jira");
  await user.click(screen.getByRole("button", { name: "Copy question" }));
  expect(await navigator.clipboard.readText()).toBe("What’s the status of CODI-101?");
  await user.click(screen.getByRole("button", { name: "Disconnect" }));
  const disconnect = within(screen.getByRole("dialog", { name: "Disconnect Jira demo?" }));
  await user.click(disconnect.getByRole("button", { name: "Disconnect" }));
  await screen.findByRole("button", { name: "Connect" });
  expect(disconnectPlugin).toHaveBeenCalledExactlyOnceWith("jira");
  expect(screen.queryByText("Connected")).toBeNull();
  expect(plugins).toHaveBeenCalledTimes(3);
});

it("opens a select without highlighting its chosen first option until Down is pressed", async () => {
  const user = setup({}, "/settings");
  await user.click(screen.getByRole("combobox", { name: "Theme" }));
  const list = await screen.findByRole("listbox");
  await waitFor(() => expect(document.activeElement).toBe(list));
  const [system, light] = within(list).getAllByRole("option");
  expect(system!.getAttribute("data-state")).toBe("checked");
  await user.keyboard("{ArrowDown}");
  await waitFor(() => expect(document.activeElement).toBe(system));
  await user.keyboard("{ArrowDown}");
  await waitFor(() => expect(document.activeElement).toBe(light));
  await user.keyboard("{ArrowUp}");
  await waitFor(() => expect(document.activeElement).toBe(system));
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("combobox", { name: "Theme" }));
  const again = await screen.findByRole("listbox");
  await waitFor(() => expect(document.activeElement).toBe(again));
});

const gitlabSite = "https://gitlab.example.test";
const gitlab: PluginStatus = {
  id: "gitlab",
  configured: true,
  connected: false,
  site: gitlabSite,
};

it("lists GitLab beside Jira, and connects and disconnects it with an access token", async () => {
  let status = gitlab;
  const connectGitLab = vi.fn<AgentFactoryClient["connectGitLab"]>(async () => {
    status = { ...gitlab, connected: true, account: "pat" };
    return { ok: true };
  });
  const disconnectPlugin = vi
    .fn<AgentFactoryClient["disconnectPlugin"]>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockImplementation(async () => {
      status = gitlab;
      return { ok: true };
    });
  const user = setup({
    plugins: async () => ({ plugins: [status, available] }),
    connectGitLab,
    disconnectPlugin,
  });
  await screen.findByRole("heading", { name: "Jira" });
  await user.click(screen.getAllByRole("button", { name: "Connect" })[0]!);
  let dialog = await screen.findByRole("dialog", { name: "Connect GitLab" });
  expect(
    within(dialog)
      .getByRole("link", { name: /Create one/ })
      .getAttribute("href"),
  ).toBe(gitlabSite + "/-/user_settings/personal_access_tokens?name=Boxes&scopes=api");
  const submit = within(dialog).getByRole("button", { name: "Connect" });
  await user.type(within(dialog).getByLabelText("Access token"), "short");
  expect(submit.hasAttribute("disabled")).toBe(true);
  await user.type(within(dialog).getByLabelText("Access token"), "-but-longer {Enter}");
  expect(connectGitLab).toHaveBeenCalledExactlyOnceWith({ token: "short-but-longer" });
  await screen.findByRole("button", { name: "Disconnect" });
  expect(screen.queryByRole("dialog")).toBeNull();

  await user.click(screen.getByRole("button", { name: "Disconnect" }));
  dialog = await screen.findByRole("dialog", { name: "Disconnect GitLab?" });
  await user.click(within(dialog).getByRole("button", { name: "Disconnect" }));
  await within(dialog).findByText(/Couldn’t disconnect GitLab/);
  await user.click(within(dialog).getByRole("button", { name: "Disconnect" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(disconnectPlugin).toHaveBeenLastCalledWith("gitlab");
  expect(await screen.findAllByRole("button", { name: "Connect" })).toHaveLength(2);
});

it("leaves for GitLab's own sign-in from the settings, with no chat to go on with", async () => {
  const start = vi.spyOn(redirect, "startRedirectSignIn").mockResolvedValue();
  const oauth = { url: gitlabSite, clientId: "app", scope: "api" };
  const user = setup({ plugins: async () => ({ plugins: [{ ...gitlab, oauth }] }) });
  await user.click(await screen.findByRole("button", { name: "Connect" }));
  await user.click(await screen.findByRole("button", { name: "Continue to GitLab" }));
  await waitFor(() =>
    expect(start).toHaveBeenCalledExactlyOnceWith(
      "gitlab-plugin",
      redirect.gitlabTarget(oauth),
      "me",
      undefined,
    ),
  );
  expect(screen.getByRole("button", { name: "Please wait…" }).hasAttribute("disabled")).toBe(true);
});
