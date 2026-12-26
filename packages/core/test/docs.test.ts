import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ROUTES } from "../src/api-contract";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** What people can read: without code blocks, which hold commands and samples. */
const prose = (markdown: string) => markdown.replace(/^ *```[^]*?^ *```/gm, "");

/** The anchor that GitHub gives a heading. */
const anchor = (heading: string) =>
  heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\- ]/gu, "")
    .replaceAll(" ", "-");

const headings = (markdown: string) =>
  [...prose(markdown).matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) => anchor(heading!));

describe("documentation", () => {
  it("describes every route of the API", () => {
    const named = (path: string) => decodeURIComponent(path).replace(/:\w+/g, ":x");
    const guides = named(
      ["docs/workspace-api.md", "docs/gitlab-reviews.md"].map(read).join("\n").replaceAll("%", ""),
    );
    const missing = Object.entries(ROUTES).flatMap(([name, route]) => {
      const path =
        typeof route === "string" ? route : (route as (...ids: string[]) => string)(":x", ":x");
      // Every plugin has these routes, and the guide names them for the one there is.
      const shown = named(path).replace("/plugins/:x", "/plugins/jira");
      return new RegExp(`${shown.replace(/[/.]/g, "\\$&")}(?![\\w/-])`).test(guides) ? [] : [name];
    });
    expect(missing).toEqual([]);
  });

  it("has links that lead somewhere", () => {
    const files = execFileSync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "*.md"],
      { cwd: root, encoding: "utf8" },
    )
      .split("\n")
      .filter((file) => file && existsSync(join(root, file)));
    const broken = files.flatMap((file) =>
      [...prose(read(file)).matchAll(/\]\(([^)\s]+)\)/g)].flatMap(([, link]) => {
        if (/^[a-z]+:/.test(link!)) return [];
        const [path, id] = link!.split("#");
        const target = path ? normalize(join(dirname(file), path)) : file;
        const found =
          existsSync(join(root, target)) &&
          (!id || !target.endsWith(".md") || headings(read(target)).includes(id));
        return found ? [] : [`${file}: ${link}`];
      }),
    );
    expect(files).toContain("README.md");
    expect(broken).toEqual([]);
  });
});
