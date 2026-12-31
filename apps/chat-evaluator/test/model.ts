/**
 * A provider of models that answers what a test has written down, one answer after the other. When
 * the app asks whether the person's own words want something done, it says yes. When it asks what to
 * suggest about a merge request, that is a reply to its first comment, or nothing without one.
 */

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Finished } from "./database";

type Reply = string | { tool: string; input: object };

export type Script = Reply[] | { refuses: number };

const suggest = (request: string): Reply => ({
  tool: "suggest",
  input: {
    suggestions: /\bC1\b/.test(request)
      ? [{ labels: ["C1"], action: "reply", title: "Answer", reason: "Asked.", reply: "Because." }]
      : [],
  },
});

export async function scriptedModel({ onTestFinished }: Finished, replies: Script) {
  /** The tools that the agent was given, over all requests. */
  const tools = new Set<string>();
  /** What it was sent, as text. */
  const asks: string[] = [];
  const left = Array.isArray(replies) ? [...replies] : [];
  let calls = 0;
  const server = createServer((request, response) => {
    let text = "";
    request.setEncoding("utf8").on("data", (part: string) => (text += part));
    request.on("end", () => {
      asks.push(text);
      if (!Array.isArray(replies))
        return void response
          .writeHead(replies.refuses, { "content-type": "application/json" })
          .end(JSON.stringify({ type: "error", error: { type: "error", message: "Refused" } }));
      const body = JSON.parse(text) as { tools?: { name: string }[] };
      const suggests = body.tools?.[0]?.name === "suggest";
      if (!suggests) for (const { name } of body.tools ?? []) tools.add(name);
      const asked = body.tools?.length ? null : /Return exactly ([A-Z_]+)/.exec(text);
      const reply = suggests
        ? suggest(text)
        : (asked?.[1] ?? left.shift() ?? "The script is over.");
      const calling = typeof reply !== "string";
      const events = [
        {
          type: "message_start",
          message: {
            id: `m${++calls}`,
            type: "message",
            role: "assistant",
            model: "claude",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 100, output_tokens: 1 },
          },
        },
        {
          type: "content_block_start",
          index: 0,
          content_block: calling
            ? { type: "tool_use", id: `toolu_${calls}`, name: reply.tool, input: {} }
            : { type: "text", text: "" },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: calling
            ? { type: "input_json_delta", partial_json: JSON.stringify(reply.input) }
            : { type: "text_delta", text: reply },
        },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: calling ? "tool_use" : "end_turn", stop_sequence: null },
          usage: { output_tokens: 5 },
        },
        { type: "message_stop" },
      ];
      response
        .writeHead(200, { "content-type": "text/event-stream" })
        .end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void server.close());
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    tools,
    asks,
    left,
  };
}
