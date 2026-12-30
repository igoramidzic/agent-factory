import { describe, expect, it } from "vitest";
import { inFolder, locate, repositoryFolders, sourcesBeside, worksIn } from "../src";
import type { ChatSource, PipelineState } from "../src";

describe("the folders of a chat's repositories", () => {
  const folders = (...names: string[]) => Object.fromEntries(repositoryFolders(names));

  it("are called like the repositories, whatever their order", () => {
    expect(folders("DEV/app", "OPS/lib")).toEqual({ "DEV/app": "app", "OPS/lib": "lib" });
    expect(folders("OPS/lib", "DEV/app")).toEqual(folders("DEV/app", "OPS/lib"));
    expect(folders("group/sub/my repo", "DEV/.github", "DEV/$(id)")).toEqual({
      "group/sub/my repo": "my-repo",
      "DEV/.github": "github",
      "DEV/$(id)": "id",
    });
  });

  it("have the team in front where two would share one", () => {
    expect(folders("DEV/app", "OPS/App", "DEV/lib")).toEqual({
      "DEV/app": "DEV-app",
      "OPS/App": "OPS-App",
      "DEV/lib": "lib",
    });
    expect(folders("A/b c", "A/b-c")).toEqual({ "A/b c": "A-b-c-2", "A/b-c": "A-b-c" });
  });

  it("never read as something that the chat must not open", () => {
    for (const name of ["credentials", "node_modules"]) {
      const folder = folders("DEV/" + name)["DEV/" + name]!;
      expect(folder).toBe("DEV-" + name);
    }
  });
});

const places = [{ folder: "app" }, { folder: "app-ui" }, { folder: "c++" }];

it("finds the repository and the path in it", () => {
  const at = (path: string) => {
    const found = locate(places, path);
    return found && [found.place.folder, found.path];
  };
  expect(at("app/src/a.ts")).toEqual(["app", "src/a.ts"]);
  expect(at("./app-ui/")).toEqual(["app-ui", ""]);
  expect(at("c++/x")).toEqual(["c++", "x"]);
  for (const path of ["", ".", "src/a.ts", "../app/x", "ap/x"]) expect(at(path)).toBeUndefined();
  // The only repository of a chat has no folder, and its paths stay what they are.
  const only = { folder: "" };
  expect(locate([only], "app/src/a.ts")).toEqual({ place: only, path: "app/src/a.ts" });
  expect([inFolder("app", "a.ts"), inFolder("app", ""), inFolder("", "a.ts")]).toEqual([
    "app/a.ts",
    "app",
    "a.ts",
  ]);
});

it.each([
  ["npm test", "app/src", ["app"]],
  ["cd ../app-ui && npm test", "app", ["app", "app-ui"]],
  ["(cd app && npm ci) && pnpm --dir=app-ui test", ".", ["app", "app-ui"]],
  ["git -C 'c++' status; make -C ./app", ".", ["app", "c++"]],
  ["cd app && npm test && cd ../app-ui && npm test", ".", ["app", "app-ui"]],
  ["bash -c 'cd app && npm test'", ".", ["app"]],
  ['cd "$PWD/app" && npm test', ".", ["app"]],
  ["pytest app/tests ./app-ui/tests", ".", ["app", "app-ui"]],
  ["cargo test --manifest-path=app/Cargo.toml", ".", ["app"]],
  ["npm --workspace app test", ".", ["app"]],
  ["node ../app/server.js", "app-ui", ["app", "app-ui"]],
  // A name that is no path to it: a plain word, a longer name, a folder of another repository.
  ["rg todo app app-ui", ".", []],
  ["cat src/app/main.ts app/main.ts; cd app", "app-ui", ["app-ui"]],
  ["curl https://example.com/app/", ".", []],
  ["cd app-old && ls", ".", []],
])("knows whose dependencies %j in %j can need", (command, cwd, folders) => {
  expect(worksIn(places, { command, cwd }).map(({ folder }) => folder)).toEqual(folders);
});

it("leaves a review fix in the repository of its request", () => {
  const contextRepos = [{ id: "lib" }] as ChatSource[];
  const options = { workflow: "conversation" as const, contextRepos };
  const reviewFix = { turn: 2 } as PipelineState["reviewFix"];
  expect(sourcesBeside({ options }, { turn: 2, reviewFix })).toEqual([]);
  expect(sourcesBeside({ options }, { turn: 3, reviewFix })).toBe(contextRepos);
});
