import { expect, it } from "vitest";
import { repoName } from "../src/lib/format";

it.each([
  ["igoramidzic/kualia-oss", "kualia-oss"],
  ["group/sub/portal", "portal"],
  ["https://github.com/igoramidzic/agent-factory.git", "agent-factory"],
  ["git@github.com:me/tools.git", "tools"],
  ["~/code/vendor-sdk/", "vendor-sdk"],
  ["solo", "solo"],
])("names %s as %s", (slug, name) => {
  expect(repoName(slug)).toBe(name);
});
