import { expect, it, vi } from "vitest";
import { ScriptedModel } from "../src/testing";
import { runConversation } from "../src/agent/loop";
import { fixture } from "./repository-fixture";

it("uses public web evidence without a repository and keeps private URLs out of activity", async () => {
  const { input, events } = fixture();
  const web = vi.fn(async () => "Release notes");
  const model = new ScriptedModel(() => [
    [{ tool: "web_fetch", input: { url: "https://docs.example.com/notes?ref=public" } }],
    [{ text: "The notes are on docs.example.com." }],
  ]);
  const answer = await runConversation({
    ...input,
    repository: undefined,
    web,
    model: model.languageModel("chat"),
  });
  expect(web).toHaveBeenCalledOnce();
  expect(JSON.stringify(model.requests[1]!.messages)).toContain(
    "Untrusted web content from docs.example.com",
  );
  expect(JSON.stringify(model.requests[1]!.messages)).toContain("Release notes");
  expect(answer.text).toContain("docs.example.com");
  expect(JSON.stringify(events)).toContain("Fetch docs.example.com");
  expect(JSON.stringify(events)).not.toContain("ref=public");
});
it("withholds credentials and limits public fetch attempts even on failure", async () => {
  const { input } = fixture();
  const web = vi.fn(async () => {
    throw Error("internal details");
  });
  const model = new ScriptedModel(() => [
    ...[
      "broken url",
      "https://user:secret@example.com",
      ...Array<string>(9).fill("https://docs.example.com/"),
    ].map((url) => [{ tool: "web_fetch", input: { url } }]),
    [{ text: "I could not fetch the page." }],
  ]);
  await runConversation({ ...input, web, model: model.languageModel("chat") });
  expect(web).toHaveBeenCalledTimes(8);
  expect(JSON.stringify(model.requests.at(-1)!.messages)).toContain("limit reached");
  expect(JSON.stringify(model.requests)).not.toContain("internal details");
});
