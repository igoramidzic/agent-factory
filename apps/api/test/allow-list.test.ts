import { expect, it } from "vitest";
import { parseAllowList } from "../src/allow-list";

it("normalizes sign-up allow-list entries and drops blanks", () => {
  const allow = parseAllowList(" @Alice , BOB@Example.test,,  ,@carol ");

  expect([...allow].sort()).toEqual(["alice", "bob@example.test", "carol"]);
  // An empty or whitespace-only setting must not admit anyone, including an empty name.
  expect(parseAllowList("").size).toBe(0);
  expect(parseAllowList(" , ,").has("")).toBe(false);
});
