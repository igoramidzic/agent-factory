import { expect, it } from "vitest";
import { runConversation, type ConversationOptions } from "../src";
import { ScriptedModel, type ScriptedTurn } from "../src/testing";

const prompt = "Open a merge request for the login fix.";

function fixture(turns: ScriptedTurn[], given: Partial<ConversationOptions> = {}) {
  const model = new ScriptedModel(() => [...turns, [{ text: "Connect GitLab below." }]]);
  const options: ConversationOptions = {
    prompt,
    gitlab: "disconnected",
    signal: new AbortController().signal,
    history: [],
    onText: async () => {},
    model: model.languageModel("chat"),
    ...given,
  };
  return { model, options };
}
const asks: ScriptedTurn[] = [[{ tool: "connect_gitlab", input: {} }]];

it("asks for the missing GitLab account, and keeps the request to go on with", async () => {
  const { model, options } = fixture(asks);
  expect(await runConversation(options)).toMatchObject({
    text: "Connect GitLab below.",
    connect: "gitlab",
    continueRequest: prompt,
  });
  expect(model.requests[0]?.system).toContain("call connect_gitlab");
  // Chats have no tool for these, connected or not, so the button must not promise them.
  expect(model.requests[0]?.system).toContain("would not let you look up issues, pipelines or");
});

it("asks for nothing unless the agent finds that the request needs it", async () => {
  const { options } = fixture([]);
  const answer = await runConversation(options);
  expect(answer).not.toHaveProperty("connect");
  expect(answer).not.toHaveProperty("continueRequest");
});

it("never passes on words that are not the requester's own", async () => {
  const { options } = fixture(asks, { requesterText: "Go on." });
  const answer = await runConversation(options);
  expect(answer).toMatchObject({ connect: "gitlab" });
  expect(answer).not.toHaveProperty("continueRequest");
});

it("knows nothing of it where GitLab is connected or not offered", async () => {
  const { model, options } = fixture([], { gitlab: undefined });
  await runConversation(options);
  expect(model.requests[0]?.tools).not.toContainEqual({ name: "connect_gitlab" });
  expect(model.requests[0]?.system).not.toContain("GitLab account is not connected");
});
