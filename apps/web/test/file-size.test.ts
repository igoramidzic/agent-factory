import { expect, it } from "vitest";
import { formatFileSize } from "../src/lib/format";

it("shows a file's size in the largest unit that fits", () => {
  expect(formatFileSize(640)).toBe("640 B");
  expect(formatFileSize(1536)).toBe("1.5 KB");
  expect(formatFileSize(12 * 1024 ** 2)).toBe("12.0 MB");
});
