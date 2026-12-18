// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

it.each([
  ["//other.example/", /Unexpected API origin/],
  [`//${location.host}/`, /Unexpected API path/],
])("rejects an authority in the API base path %s before sending a token", async (base, error) => {
  vi.spyOn(document, "baseURI", "get").mockReturnValue(location.origin + base);
  const api = vi.fn<typeof fetch>(async () => new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", api);
  const { clientsFor } = await import("../src/lib/session");
  await expect(clientsFor("secret", vi.fn()).client.me()).rejects.toThrow(error);
  expect(api).not.toHaveBeenCalled();
});

it("keeps prefixed account requests on the page origin and reports expired sessions", async () => {
  vi.spyOn(document, "baseURI", "get").mockReturnValue(location.origin + "/factory/");
  const api = vi.fn<typeof fetch>(async () => new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", api);
  const { clientsFor } = await import("../src/lib/session");
  const expired = vi.fn();
  await expect(clientsFor("secret", expired).account.logout()).rejects.toMatchObject({
    status: 401,
  });
  expect(api).toHaveBeenCalledWith(
    "/factory/v1/auth/logout",
    expect.objectContaining({ mode: "same-origin", redirect: "error" }),
  );
  expect(expired).toHaveBeenCalledOnce();
});
