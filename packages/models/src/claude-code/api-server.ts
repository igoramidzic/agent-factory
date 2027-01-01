/**
 * Answers as the API of Anthropic does, but from the Claude Code of this machine. It is for a program
 * that is started here and only knows the API, such as the chat service of a test chat, which has to
 * run as it does for people. Only this machine reaches it, and only with the key that it gives.
 */

import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { APICallError } from "ai";
import { z } from "zod";
import { modelFailure } from "../watched";
import { createClaudeCode } from "./index";
import { failure, type Answer, type ClaudeRun, type Said, type Session } from "./session";

/** A tool of the program can be a command that runs for minutes. */
const WAITS_MS = 15 * 60_000;

const block = z.looseObject({ type: z.string() });
const content = z.union([
  z.string().transform((text): Said["content"] => [{ type: "text", text }]),
  z.array(block.transform(({ cache_control: _, ...rest }): Said["content"][number] => rest)),
]);
/** What matters here of a request. */
const REQUEST = z.object({
  model: z.string(),
  stream: z.literal(true),
  max_tokens: z.number(),
  output_config: z.object({ effort: z.string().optional() }).optional(),
  system: content.default([]),
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content })).min(1),
  tools: z
    .array(
      z.object({ name: z.string(), description: z.string().optional(), input_schema: z.unknown() }),
    )
    .default([]),
});
type Request = z.infer<typeof REQUEST>;

const textOf = (blocks: unknown) =>
  typeof blocks === "string"
    ? blocks
    : (blocks as Said["content"])
        .flatMap(({ type, text }) => (type === "text" ? [String(text)] : []))
        .join("\n\n");
/** Each part of what was said. Parts of one side in a row are one message in the next request. */
const partsOf = (messages: readonly Said[]) =>
  messages.flatMap(({ role, content }) => content.map((part) => role + JSON.stringify(part)));

/** One run of the program's loop. */
interface Run {
  session: Session;
  system: string;
  /** What it was sent last. */
  sent: string[];
}

export interface ClaudeCodeServer {
  /** In the place of the API's own address, and the key for it. */
  url: string;
  key: string;
  /** Ends every process that still runs. */
  stop(): Promise<void>;
}

export async function serveClaudeCode(
  options: Parameters<typeof createClaudeCode>[0] = {},
): Promise<ClaudeCodeServer> {
  const claude = createClaudeCode(options);
  const key = randomUUID();
  const runs = new Set<Run>();

  async function begin(
    { model, tools, messages, ...request }: Request,
    system: string,
    sent: string[],
  ) {
    const [prompt, ...before] = messages.toReversed();
    // Claude Code cannot begin with the result of a call that it knows nothing of.
    if (prompt!.content.some(({ type }) => type === "tool_result"))
      throw failure("The run is over.", 500);
    const start: ClaudeRun = {
      model,
      system,
      tools: tools.map(({ input_schema: inputSchema, ...tool }) => ({ ...tool, inputSchema })),
      effort: request.output_config?.effort,
      maxOutputTokens: request.max_tokens,
      before: before.toReversed(),
      prompt: prompt!.content,
      idleMs: WAITS_MS,
    };
    const session = await claude.start(start, () => runs.delete(run));
    const run: Run = { session, system, sent };
    runs.add(run);
    return run;
  }

  /** Has the run that a request goes on with answer, or a new one. */
  async function next(request: Request, signal: AbortSignal): Promise<Answer> {
    const { messages, tools } = request;
    const system = textOf(request.system);
    const parts = partsOf(messages);
    const last = messages.at(-1)!;
    const answers = last.content.filter(({ type }) => type === "tool_result");
    const calls = new Set(answers.map(({ tool_use_id: id }) => String(id)));
    /** With the results of all calls that it waits for. */
    const waited = [...runs].find(
      ({ session: { open } }) => open.length > 0 && open.every((call) => calls.has(call)),
    );
    /** With a word to an answer that the program could not use, and does not repeat. */
    const discarded = [...runs].find(
      ({ sent }) =>
        sent.length < parts.length &&
        sent.every((part, index) => part === parts[index]) &&
        parts.slice(sent.length).every((part) => part.startsWith("user")),
    );
    let run = waited ?? discarded;
    if (run) {
      const news = system.startsWith(run.system)
        ? system.slice(run.system.length).trim()
        : `From now on these are your instructions:\n\n${system}`;
      if (!system.startsWith(run.system)) run.system = system;
      const said = waited
        ? textOf(last.content)
        : textOf(last.content.slice(run.sent.length - parts.length));
      run.session.offer(
        tools.map(({ input_schema: inputSchema, ...tool }) => ({ ...tool, inputSchema })),
      );
      run.session.reply(
        waited
          ? answers
              .filter(({ tool_use_id: id }) => waited.session.open.includes(String(id)))
              .map(({ tool_use_id: id, content = "", is_error }) => ({
                call: String(id),
                text: textOf(content),
                isError: is_error === true,
              }))
          : [],
        [said, news].filter(Boolean).join("\n\n"),
      );
      run.sent = parts;
    } else run = await begin(request, system, parts);
    return run.session.next(signal);
  }

  async function respond(request: IncomingMessage, response: ServerResponse) {
    if (request.headers["x-api-key"] !== key) throw failure("This is not the key.", 401);
    if (request.method !== "POST" || !request.url?.endsWith("/messages"))
      throw failure("There is only one thing to ask for here.", 404);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const asked = REQUEST.safeParse(JSON.parse(Buffer.concat(chunks).toString()));
    if (!asked.success) throw failure("Claude Code cannot be asked this.", 400);
    const gone = new AbortController();
    response.once("close", () => gone.abort(new Error("Nobody waits for it any more.")));
    const events = eventsOf(await next(asked.data, gone.signal));
    response
      .writeHead(200, { "content-type": "text/event-stream" })
      .end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
  }

  const server = createServer((request, response) => {
    respond(request, response).catch((error: unknown) => {
      const limit = modelFailure(error) === "limit";
      const status = APICallError.isInstance(error) ? (error.statusCode ?? 500) : 500;
      const message = APICallError.isInstance(error) ? error.message : "It failed.";
      response
        // A limit of the plan does not pass within seconds, so nobody should ask again at once.
        .writeHead(limit ? 400 : status, { "content-type": "application/json" })
        .end(JSON.stringify({ type: "error", error: { type: "api_error", message } }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    key,
    async stop() {
      claude.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function eventsOf({ model, blocks, stop, usage }: Answer) {
  const said = [...blocks.values()].filter(
    ({ type, text }) => type === "tool_use" || (type === "text" && text),
  );
  return [
    {
      type: "message_start",
      message: {
        id: `msg_${randomUUID()}`,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { ...usage, output_tokens: 0 },
      },
    },
    ...said.flatMap(({ type, id, name, text }, index) => [
      {
        type: "content_block_start",
        index,
        content_block: type === "text" ? { type, text: "" } : { type, id, name, input: {} },
      },
      {
        type: "content_block_delta",
        index,
        delta:
          type === "text"
            ? { type: "text_delta", text }
            : { type: "input_json_delta", partial_json: text || "{}" },
      },
      { type: "content_block_stop", index },
    ]),
    {
      type: "message_delta",
      delta: { stop_reason: stop || "end_turn", stop_sequence: null },
      usage: { output_tokens: usage.output_tokens ?? 0 },
    },
    { type: "message_stop" },
  ];
}
