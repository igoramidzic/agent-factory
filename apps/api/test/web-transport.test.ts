import { EventEmitter } from "node:events";
import type { LookupFunction } from "node:net";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { createWebFetch } from "../src/web-fetch";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("node:https", () => ({ default: { request } }));

it("pins DNS for the connection, keeps the TLS hostname and stops reading at the byte limit", async () => {
  const resolve = vi.fn(async () => ["93.184.216.34", "2606:4700:4700::1111"]);
  const fetch = createWebFetch({ resolve, proxied: false });
  const signal = new AbortController().signal;
  const page = "https://docs.example.com/guide";
  const responses: PassThrough[] = [];
  const bodies = [Buffer.from("hello"), Buffer.alloc(1024 * 1024 + 99, 65)];
  request.mockImplementation(
    (url: URL, options: { lookup: LookupFunction }, receive: (response: PassThrough) => void) => {
      expect(url.href).toBe(page);
      expect(options).toMatchObject({
        agent: false,
        method: "GET",
        headers: { "accept-encoding": "identity" },
      });
      const first = vi.fn();
      const all = vi.fn();
      options.lookup(url.hostname, {}, first);
      options.lookup(url.hostname, { all: true }, all);
      expect(first).toHaveBeenCalledWith(null, "93.184.216.34", 4);
      expect(all).toHaveBeenCalledWith(null, [
        { address: "93.184.216.34", family: 4 },
        { address: "2606:4700:4700::1111", family: 6 },
      ]);
      return Object.assign(new EventEmitter(), {
        end() {
          const response = Object.assign(new PassThrough(), {
            statusCode: 200,
            headers: { "content-type": "text/plain" },
          });
          responses.push(response);
          receive(response);
          response.write(bodies.shift()!);
          if (responses.length === 1) response.end();
        },
      });
    },
  );
  expect(await fetch(page, signal)).toBe("hello");
  expect(resolve).toHaveBeenCalledOnce();
  expect(await fetch(page, signal)).toBe("A".repeat(12000) + "\n[Page cut short here]");
  expect(responses[1]?.destroyed).toBe(true);
  expect(resolve).toHaveBeenCalledTimes(2);
});

it("cancels during DNS resolution without sending a request", async () => {
  const controller = new AbortController();
  const resolve = vi.fn(() => new Promise<string[]>(() => {}));
  const send = vi.fn();
  const read = createWebFetch({ resolve, request: send, proxied: false })(
    "https://docs.example.com",
    controller.signal,
  );
  controller.abort();
  await expect(read).rejects.toThrow("cancelled");
  expect(resolve).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});
