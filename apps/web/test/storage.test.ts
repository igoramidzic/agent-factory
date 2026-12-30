import { afterEach, expect, it, vi } from "vitest";
import { store, stored, storedJson } from "@/lib/storage";

afterEach(() => vi.unstubAllGlobals());

it("keeps a value until it is forgotten, each area by itself", () => {
  for (const area of ["localStorage", "sessionStorage"]) {
    const entries = new Map<string, string>();
    vi.stubGlobal(area, {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    });
  }
  expect(store("a", '{"b":1}', "sessionStorage")).toBe(true);
  expect(storedJson("a", "sessionStorage")).toEqual({ b: 1 });
  expect(stored("a")).toBeNull();
  store("a", null, "sessionStorage");
  expect(stored("a", "sessionStorage")).toBeNull();
});

it("forgets rather than throws where storage is off, full or holds something else", () => {
  const blocked = () => {
    throw new Error("Storage is off");
  };
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
  expect(stored("a")).toBeNull();
  expect(storedJson("a")).toBeNull();
  expect(store("a", "b")).toBe(false);
  vi.stubGlobal("localStorage", { getItem: () => "not json" });
  expect(storedJson("a")).toBeNull();
});
