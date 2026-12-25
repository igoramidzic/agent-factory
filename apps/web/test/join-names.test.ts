import { expect, it } from "vitest";
import { joinNames } from "../src/lib/format";

it("joins names into one phrase", () => {
  expect(joinNames(["Ada", "Sam", "Kim"])).toBe("Ada, Sam, and Kim");
});
