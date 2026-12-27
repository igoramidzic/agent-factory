import { expect, it, vi } from "vitest";
import { ChatExport } from "../src/chat-export";

const chat = (id: number) => ({
  id: String(id),
  title: `Chat ${id}, continued`,
  status: "succeeded",
  createdAt: new Date("2026-12-01T00:00:00Z"),
});
const page = Array.from({ length: 200 }, (_, index) => chat(index));

it("writes chats as CSV", async () => {
  const query = vi.fn().mockResolvedValueOnce({ rows: page }).mockResolvedValue({ rows: [] });
  const csv = await new ChatExport({ query }).csv("someone");
  expect(csv.split("\n").slice(0, 2)).toEqual([
    "id,title,status,created",
    '0,"Chat 0, continued",succeeded,2026-12-01T00:00:00.000Z',
  ]);
});

it("archives what was exported", async () => {
  const query = vi.fn().mockResolvedValue({ rowCount: 2 });
  expect(await new ChatExport({ query }).archive("someone", ["a", "b"])).toBe(2);
});

it("writes only the header for someone without chats", async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  expect(await new ChatExport({ query }).csv("someone")).toBe("id,title,status,created\n");
});
