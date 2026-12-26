import { expect, it } from "vitest";
import {
  diagramLimits,
  fileLines,
  filePath,
  parseDiagram,
  type Diagram,
} from "../src/api-contract";

const good = {
  groups: [{ id: "api", label: "API service" }],
  parts: [
    { id: "web", label: "Web app", kind: "client" },
    {
      id: "auth",
      label: "Sign-in check",
      kind: "service",
      group: "api",
      note: "Finds the person by the token's hash",
      files: ["src/auth.ts:20-44"],
    },
    { id: "db", label: "PostgreSQL", kind: "database" },
  ],
  links: [
    { from: "web", to: "auth", label: "HTTPS" },
    { from: "auth", to: "db", async: true },
  ],
  flows: [
    {
      title: "Send a message",
      steps: [
        { from: "web", to: "auth", sends: "POST /messages", say: "The web app sends it." },
        { from: "auth", say: "The token is checked." },
        { from: "auth", to: "web", say: "The answer comes back." },
      ],
    },
  ],
};
const problems = (value: unknown) => {
  const read = parseDiagram(typeof value === "string" ? value : JSON.stringify(value));
  return "problems" in read ? read.problems : [];
};

it("reads a diagram, and what it leaves out is empty", () => {
  expect(parseDiagram(JSON.stringify(good))).toEqual({ diagram: good });
  const parts: Diagram["parts"] = [{ id: "web", label: "Web app", kind: "client" }];
  expect(parseDiagram(JSON.stringify({ parts }))).toEqual({
    diagram: { groups: [], parts, links: [], flows: [] },
  });
});

it("names each part, link and step that does not fit, and where it is", () => {
  const [web, auth, db] = good.parts;
  expect(
    problems({
      groups: [...good.groups, ...good.groups],
      parts: [web, { ...auth, group: "service" }, db, db],
      links: [
        { from: "web", to: "redis" },
        { from: "web", to: "api" },
        { from: "db", to: "db" },
        { from: "web", to: "auth" },
        { from: "web", to: "auth" },
      ],
      flows: [
        {
          title: "Read",
          steps: [
            { from: "web", to: "db", say: "Skips the service." },
            { from: "auth", to: "auth", say: "Thinks." },
            { from: "cache", say: "Is not there." },
          ],
        },
      ],
    }),
  ).toEqual([
    'groups[1].id: "api" is used twice',
    'parts[3].id: "db" is used twice',
    'parts[1].group: No group has the id "service"',
    'links[0].to: No part has the id "redis"',
    'links[1].to: "api" is a group. Name one of its parts',
    'links[2]: Joins "db" to itself',
    'links[4]: Repeats the link from "web" to "auth". Keep one',
    'flows[0].steps[0]: No link joins "web" and "db". Add it, or go through the parts between them',
    'flows[0].steps[1]: Leave out "to" for work inside "auth"',
    'flows[0].steps[2].from: No part has the id "cache"',
  ]);
});

it("refuses what is no diagram, holds too much or uses fields nobody draws", () => {
  expect(problems("graph TD; a-->b")).toEqual([
    expect.stringMatching(/^It is not valid JSON: /) as string,
  ]);
  expect(problems({ parts: [] })).toHaveLength(1);
  expect(problems({ parts: [{ id: "a", label: "A", kind: "lambda" }] })).toEqual([
    expect.stringMatching(/^parts\[0\]\.kind: .*"queue"/) as string,
  ]);
  expect(problems({ parts: [{ id: "a", label: "A\nB", kind: "job", x: 4 }] })).toEqual([
    "parts[0].label: Use one line without control characters",
    expect.stringMatching(/^parts\[0\]: .*"x"/) as string,
  ]);
  const many = (length: number) =>
    Array.from({ length }, (_, n) => ({ id: "p" + n, label: "Part", kind: "module" }));
  expect(problems({ parts: many(diagramLimits.parts) })).toEqual([]);
  expect(problems({ parts: many(diagramLimits.parts + 1) })).toHaveLength(1);
  // Much that is wrong is cut short, so that the answer stays readable.
  const lost = many(15).map((part) => ({ ...part, group: "none" }));
  expect(problems({ parts: lost })).toHaveLength(11);
  expect(problems({ parts: lost }).at(-1)).toBe("And 5 more");
});

it("tells a file from the lines it names", () => {
  const files = ["src/auth.ts", "src/auth.ts:12", "./src/auth.ts:12-40", "acme/api//src/a.ts:3"];
  expect(files.map(filePath)).toEqual([
    "src/auth.ts",
    "src/auth.ts",
    "src/auth.ts",
    "acme/api//src/a.ts",
  ]);
  expect(files.map(fileLines)).toEqual([
    undefined,
    { start: 12, end: 12 },
    { start: 12, end: 40 },
    { start: 3, end: 3 },
  ]);
});
