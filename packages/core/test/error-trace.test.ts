import { expect, it } from "vitest";
import { traceOf } from "../src/error-trace";

it("says what an error is and where it came from, without its words", () => {
  const refused = Object.assign(new Error("connect secret.example"), { code: "ECONNREFUSED" });
  const trace = traceOf(new TypeError("You sent: a secret", { cause: refused }));
  expect(trace).toMatchObject({
    error: "TypeError",
    cause: { error: "Error", code: "ECONNREFUSED" },
  });
  expect(trace.at).toHaveLength(3);
  expect(JSON.stringify(trace)).not.toContain("secret");
});

it("says what kind of thing was thrown that is no error", () => {
  expect(traceOf("a secret")).toEqual({ error: "string" });
  expect(traceOf(undefined)).toEqual({});
});
