/** Claude Code as a test wants it. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What the script of a test finds: it speaks as Claude Code does, to whoever started it. */
const STAND_IN = `
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [log, ...args] = process.argv.slice(2);
const note = (entry) => appendFileSync(log, JSON.stringify(entry) + "\\n");
const write = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const heard = async () => JSON.parse((await lines.next()).value).message.content;
const hear = async () => (await heard())[0].text;
const flag = (name) => args.find((arg) => arg.startsWith("--" + name + "="))?.slice(name.length + 3);
const before = () => readFileSync(flag("resume"), "utf8").trim().split("\\n").map((line) => JSON.parse(line));
const { url } = Object.values(JSON.parse(flag("mcp-config")).mcpServers)[0];
const rpc = async (method, params = {}) => {
  const response = await fetch(url, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  if (!response.headers.get("content-type").includes("event-stream")) return (await response.json()).result;
  let result, text = "";
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    text += chunk;
    for (let end; (end = text.indexOf("\\n\\n")) >= 0; text = text.slice(end + 2)) {
      const said = JSON.parse(text.slice(text.indexOf("data: ") + 6, end));
      if (said.method === "notifications/tools/list_changed") note({ tools: await tools() });
      else result = said.result;
    }
  }
  return result;
};
const tools = async () => (await rpc("tools/list")).tools.map(({ name }) => name);
const event = (event) => write({ type: "stream_event", event, parent_tool_use_id: null });
const answer = (blocks, stop) => {
  event({ type: "message_start", message: { model: "claude-served", usage: { input_tokens: 5, cache_read_input_tokens: 70, cache_creation_input_tokens: 25, output_tokens: 1 } } });
  blocks.forEach(({ text, ...block }, index) => {
    event({ type: "content_block_start", index, content_block: block });
    const delta = block.type === "text" ? { type: "text_delta", text } : { type: "input_json_delta", partial_json: text };
    event({ type: "content_block_delta", index, delta });
    event({ type: "content_block_stop", index });
  });
  event({ type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 9 } });
  event({ type: "message_stop" });
};
const call = (id, input, name = "read") => ({ type: "tool_use", id, name: "mcp__work__" + name, text: JSON.stringify(input) });
const run = async (id) => {
  const { content, isError } = await rpc("tools/call", { name: "read", arguments: {}, _meta: { "claudecode/toolUseId": id } });
  note({ id, text: content[0].text, isError });
};
const say = (text) => answer([{ type: "text", text }], "end_turn");
const result = (more) => write({ type: "result", subtype: "success", ...more });
write({ type: "system", subtype: "init", apiKeySource: "none" });
`;

/** What starts it, and what its `note` wrote down. */
export function claudeStandIn(script: string) {
  const folder = mkdtempSync(join(tmpdir(), "claude-stand-in-"));
  const [file, log] = [join(folder, "claude.mjs"), join(folder, "log")];
  writeFileSync(file, STAND_IN + script);
  writeFileSync(log, "");
  return {
    command: [process.execPath, file, log],
    noted: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    remove: () => rmSync(folder, { recursive: true, force: true }),
  };
}
