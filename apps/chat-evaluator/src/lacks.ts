/** What test chats need and cannot have here, so that they are left out and not called broken. */

import type { Need } from "@af/chat-cases";
import type { Settings } from "./settings";

export function lacksOf(
  settings: Pick<
    Settings,
    "AF_CHAT_SHELL" | "AF_SANDBOX_PROVIDER" | "AF_CHAT_WEB" | "AF_CHAT_WEB_PROXY"
  >,
  env: Record<string, string | undefined> = process.env,
): Set<Need> {
  const { AF_CHAT_SHELL: shell, AF_SANDBOX_PROVIDER, AF_CHAT_WEB, AF_CHAT_WEB_PROXY } = settings;
  const lacks = new Set<Need>();
  if (!(shell ?? AF_SANDBOX_PROVIDER !== "process")) lacks.add("shell");
  // Behind a proxy the chats offer no web pages, unless they are told that they may.
  const proxied =
    env.NODE_USE_ENV_PROXY === "1" &&
    !!(env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy);
  if (!AF_CHAT_WEB || (proxied && !AF_CHAT_WEB_PROXY)) lacks.add("web");
  return lacks;
}
