/**
 * Claude through the Claude Code that is installed on this machine, on the plan of whoever is signed
 * in to it. It is for work that a person starts for themselves here, such as evaluations. It is not
 * among the providers of the registry, so that no service can offer it to others.
 *
 * Claude Code signs in by itself. Nothing here reads its credentials.
 *
 * It runs a loop of its own, and so do we. So each of our runs is one process: it asks for our tools
 * over MCP, and each call waits here until our loop comes back with its result in the next request.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { isTracing, type LanguageModel } from "@af/core";
import { APICallError, type LanguageModelMiddleware } from "ai";
import { tracedModel } from "./traced";

type Model = Parameters<NonNullable<LanguageModelMiddleware["wrapStream"]>>[0]["model"];
type Options = Parameters<Model["doStream"]>[0];
type StreamPart =
  Awaited<ReturnType<Model["doStream"]>>["stream"] extends ReadableStream<infer Part>
    ? Part
    : never;
type Message = Options["prompt"][number];
type ToolPart = Extract<Message, { role: "tool" }>["content"][number];
type FinishReason = Extract<StreamPart, { type: "finish" }>["finishReason"]["unified"];

const SERVER = "work";
const TOOL = `mcp__${SERVER}__`;
/** Our loop does not say when it is done. Its tools are fast, so nobody comes back after this. */
const IDLE_MS = 30_000;
/** How long Claude Code may take to ask for tools that changed, and then to take them up. */
const LISTS_MS = 5000;
const TAKES_UP_MS = 100;
/**
 * All that Claude Code gets of our environment. A key for the API in there would be used before the
 * plan, and paid for.
 */
const PASSED = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "TMPDIR",
  "SHELL",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_CODE_OAUTH_TOKEN",
];
const EFFORTS = ["low", "medium", "high", "xhigh"];
const FINISHED: Record<string, FinishReason> = {
  tool_use: "tool-calls",
  end_turn: "stop",
  stop_sequence: "stop",
  max_tokens: "length",
  refusal: "content-filter",
};
const PLAN_LIMIT = /hit your .*limit|usage limit|limit reached|out of .*(?:usage|credits)/i;

interface Usage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}
interface Block {
  type: string;
  id?: string;
  name?: string;
  text?: string;
}
type StreamEvent =
  | { type: "message_start"; message: { model: string; usage: Usage } }
  | { type: "content_block_start"; index: number; content_block: Block }
  | {
      type: "content_block_delta";
      index: number;
      delta: { type: string; text?: string; partial_json?: string };
    }
  | { type: "message_delta"; delta: { stop_reason?: string | null }; usage?: Usage }
  | { type: "message_stop" | "content_block_stop" | "ping" };
/** The lines that matter here of those that `--output-format stream-json` writes. */
type Line =
  | { type: "system"; subtype: string; apiKeySource?: string }
  | { type: "stream_event"; event: StreamEvent; parent_tool_use_id?: string | null }
  | { type: "rate_limit_event"; rate_limit_info: { status?: string; isUsingOverage?: boolean } }
  | {
      type: "result";
      subtype: string;
      is_error?: boolean;
      result?: string;
      api_error?: string | null;
      api_error_status?: number | null;
    };

/** One answer of the model. */
export interface Answer {
  model: string;
  blocks: Map<number, { type: string; id: string; name: string; text: string }>;
  stop: string;
  usage: Usage;
}
interface Result {
  text: string;
  isError: boolean;
}
export interface ClaudeTool {
  name: string;
  description?: string | undefined;
  inputSchema: unknown;
}
/** A message as the API of Anthropic has it, which is also how Claude Code keeps it. */
export interface Said {
  role: "user" | "assistant";
  content: { type: string; [key: string]: unknown }[];
}
/** What one process is started with. */
export interface ClaudeRun {
  model: string;
  system: string;
  tools: readonly ClaudeTool[];
  effort?: string | undefined;
  maxOutputTokens?: number | undefined;
  /** What was said before. It ends with an answer. */
  before?: readonly Said[];
  prompt: Said["content"];
  /** Nobody comes back with the results of its calls after this. */
  idleMs?: number;
}
interface Rpc {
  id?: string | number;
  method: string;
  params?: {
    protocolVersion?: string;
    name?: string;
    _meta?: Record<string, unknown>;
  };
}

/** Its own words can hold parts of the request, so only ours are kept. */
export const failure = (message: string, statusCode: number) =>
  new APICallError({
    message,
    statusCode,
    url: "claude-code",
    requestBodyValues: {},
    // Claude Code has tried again itself, and its process is over.
    isRetryable: false,
  });
const planLimit = () => failure("The usage limit of the plan is reached.", 429);

function failureOf({ result = "", api_error, api_error_status }: Line & { type: "result" }) {
  if (PLAN_LIMIT.test(result)) return planLimit();
  if (api_error === "no_credential") return failure("Claude Code is not signed in.", 401);
  return failure("Claude Code could not get an answer.", api_error_status ?? 500);
}

const textOf = (message: Message): string =>
  typeof message.content === "string"
    ? message.content
    : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

function resultOf(part: Extract<ToolPart, { type: "tool-result" }>): Result {
  const { output } = part;
  if (output.type === "text" || output.type === "error-text")
    return { text: output.value, isError: output.type === "error-text" };
  if (output.type === "execution-denied")
    return { text: output.reason ?? "It was denied.", isError: true };
  return { text: JSON.stringify(output.value), isError: output.type === "error-json" };
}

/** One run of our loop, and the process that answers it. */
export class Session {
  readonly id = randomUUID();
  tools: readonly ClaudeTool[];
  private readonly folder = mkdtempSync(join(tmpdir(), "claude-code-"));
  private readonly child: ChildProcess;
  private idle: NodeJS.Timeout | undefined;
  private over: Error | undefined;
  private draft: Answer | undefined;
  /** Answers that nobody has asked for yet. */
  private answers: Answer[] = [];
  private waiting:
    { resolve: (answer: Answer) => void; reject: (error: Error) => void } | undefined;
  /** Calls of the last answer. */
  open: string[] = [];
  /** Claude Code has yet to hear that there are other tools now. */
  private changed = false;
  /** Told when it asks for the tools. */
  private listed = () => {};
  private readonly idleMs: number;
  /** By call: what our loop made of it, and who waits for that. Either can come first. */
  private readonly results = new Map<string, Result>();
  private readonly asked = new Map<string, (result: Result) => void>();

  constructor(
    [command, ...args]: string[],
    port: number,
    {
      model,
      system,
      tools,
      effort,
      maxOutputTokens,
      before = [],
      prompt,
      idleMs = IDLE_MS,
    }: ClaudeRun,
    private readonly ended: (session: Session) => void,
  ) {
    this.tools = tools;
    this.idleMs = idleMs;
    const servers = {
      mcpServers: { [SERVER]: { type: "http", url: `http://127.0.0.1:${port}/${this.id}` } },
    };
    const env: NodeJS.ProcessEnv = {
      ...Object.fromEntries(
        PASSED.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
      ),
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      // Our loop decides what is dropped, and all tools are there from the start.
      DISABLE_AUTO_COMPACT: "1",
      ENABLE_TOOL_SEARCH: "false",
      MAX_MCP_OUTPUT_TOKENS: "200000",
      MCP_TOOL_TIMEOUT: "900000",
      ...(maxOutputTokens && { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutputTokens) }),
    };
    this.child = spawn(
      command!,
      [
        ...args,
        "-p",
        "--verbose",
        "--include-partial-messages",
        "--input-format=stream-json",
        "--output-format=stream-json",
        `--model=${model}`,
        ...(effort && EFFORTS.includes(effort) ? [`--effort=${effort}`] : []),
        // Nothing but what we say: no tools, settings, instructions, hooks or skills of its own.
        `--system-prompt=${system}`,
        "--tools=",
        "--setting-sources=",
        "--disable-slash-commands",
        "--no-session-persistence",
        ...(before.length ? [`--resume=${this.remember(before)}`] : []),
        "--strict-mcp-config",
        `--mcp-config=${JSON.stringify(servers)}`,
        `--allowedTools=mcp__${SERVER}`,
      ],
      // In an empty folder, so that it finds no project.
      { cwd: this.folder, env, stdio: ["pipe", "pipe", "ignore"] },
    );
    this.child.once("error", () => this.end(failure("Claude Code could not be started.", 401)));
    this.child.once("close", () => this.end(failure("Claude Code ended early.", 500)));
    // It can be gone before it has read everything. Its end says so already.
    this.child.stdin!.on("error", () => {});
    createInterface({ input: this.child.stdout! }).on("line", (line) => {
      let read: Line;
      try {
        read = JSON.parse(line) as Line;
      } catch {
        // Not everything that it writes is JSON.
        return;
      }
      this.read(read);
    });
    this.write(prompt);
  }

  /** The next answer of the model. */
  next(signal?: AbortSignal): Promise<Answer> {
    clearTimeout(this.idle);
    if (this.over) return Promise.reject(this.over);
    return new Promise((resolve, reject) => {
      const aborted = () => this.end(signal!.reason as Error);
      const settle =
        <T>(done: (value: T) => void) =>
        (value: T) => {
          signal?.removeEventListener("abort", aborted);
          done(value);
        };
      signal?.addEventListener("abort", aborted, { once: true });
      this.waiting = { resolve: settle(resolve), reject: settle(reject) };
      this.deliver();
    });
  }

  /**
   * What our loop says to the last answer: the results of its calls, or why it cannot use it. `more`
   * goes with the last result, or stands alone.
   */
  reply(results: readonly (Result & { call: string })[], more: string) {
    // Its calls were not run, and each one waits for an answer.
    if (!results.length && this.open.length)
      for (const call of this.open) this.give(call, { text: more, isError: true });
    else if (!results.length) this.write([{ type: "text", text: more }]);
    for (const [index, { call, text, isError }] of results.entries()) {
      const ends = more && index === results.length - 1;
      this.give(call, { text: ends ? `${text}\n\n${more}` : text, isError });
    }
  }

  /** The tools that there are from now on. Claude Code keeps those that it had, too. */
  offer(tools: readonly ClaudeTool[]) {
    const had = new Set(this.tools.map(({ name }) => name));
    this.changed ||= tools.some(({ name }) => !had.has(name));
    this.tools = tools;
  }

  /** Whether it has yet to hear of new tools. Whoever asks has to say so. */
  takeChange(): boolean {
    const { changed } = this;
    this.changed = false;
    return changed;
  }

  /** Until it has asked for the tools again, and can offer them to the model. */
  async lists() {
    await Promise.race([new Promise<void>((resolve) => (this.listed = resolve)), sleep(LISTS_MS)]);
    await sleep(TAKES_UP_MS);
  }

  list(): readonly ClaudeTool[] {
    this.listed();
    return this.tools;
  }

  /** Waits for what our loop makes of a call. */
  ask(call: string): Promise<Result> {
    const result = this.results.get(call);
    if (result) return Promise.resolve(result);
    return new Promise((resolve) => this.asked.set(call, resolve));
  }

  end(error: Error) {
    if (this.over) return;
    this.over = error;
    clearTimeout(this.idle);
    this.child.kill("SIGTERM");
    for (const resolve of this.asked.values()) resolve({ text: "It is over.", isError: true });
    rmSync(this.folder, { recursive: true, force: true });
    this.waiting?.reject(error);
    this.waiting = undefined;
    this.ended(this);
  }

  private give(call: string, result: Result) {
    this.results.set(call, result);
    this.asked.get(call)?.(result);
    this.asked.delete(call);
  }

  private write(content: Said["content"]) {
    const message = { role: "user", content };
    this.child.stdin!.write(JSON.stringify({ type: "user", message }) + "\n");
  }

  /** Writes down what was said before, as Claude Code does that for itself, and says where. */
  private remember(before: readonly Said[]): string {
    const file = join(this.folder, `${this.id}.jsonl`);
    let parentUuid: string | null = null;
    const lines = before.map(({ role, content }) => {
      const uuid = randomUUID();
      const line = {
        parentUuid,
        isSidechain: false,
        type: role,
        uuid,
        timestamp: new Date().toISOString(),
        sessionId: this.id,
        cwd: this.folder,
        message: {
          role,
          ...(role === "assistant" && { id: `msg_${uuid}`, type: "message", model: "", usage: {} }),
          content: content.map((block) =>
            block.type === "tool_use" ? { ...block, name: TOOL + String(block.name) } : block,
          ),
        },
      };
      parentUuid = uuid;
      return JSON.stringify(line) + "\n";
    });
    writeFileSync(file, lines.join(""));
    return file;
  }

  private read(line: Line) {
    // Never the API, which costs money. Without a key it uses the plan, and says "none".
    if (line.type === "system" && line.apiKeySource && line.apiKeySource !== "none")
      return this.end(failure("Claude Code uses a key and not a plan.", 401));
    // Past the limit of the plan, usage credits would pay for the rest.
    if (line.type === "rate_limit_event") {
      const { status, isUsingOverage } = line.rate_limit_info;
      if (status === "rejected" || isUsingOverage) this.end(planLimit());
      return;
    }
    if (line.type === "result" && (line.is_error || line.subtype !== "success"))
      return this.end(failureOf(line));
    if (line.type === "stream_event" && !line.parent_tool_use_id) this.follow(line.event);
  }

  private follow(event: StreamEvent) {
    if (event.type === "message_start") {
      const { model, usage } = event.message;
      this.draft = { model, usage, blocks: new Map(), stop: "" };
      return;
    }
    const { draft } = this;
    if (!draft) return;
    if (event.type === "content_block_start") {
      const { type, id = "", name = "", text = "" } = event.content_block;
      const own = name.startsWith(TOOL) ? name.slice(TOOL.length) : name;
      draft.blocks.set(event.index, { type, id, name: own, text });
    } else if (event.type === "content_block_delta") {
      const block = draft.blocks.get(event.index);
      if (block) block.text += event.delta.text ?? event.delta.partial_json ?? "";
    } else if (event.type === "message_delta") {
      draft.stop = event.delta.stop_reason ?? draft.stop;
      const counted = Object.entries(event.usage ?? {}).filter(([, count]) => count !== null);
      draft.usage = { ...draft.usage, ...(Object.fromEntries(counted) as Usage) };
    } else if (event.type === "message_stop") {
      this.draft = undefined;
      this.open = [...draft.blocks.values()].flatMap(({ type, id }) =>
        type === "tool_use" ? [id] : [],
      );
      this.answers.push(draft);
      this.deliver();
    }
  }

  private deliver() {
    if (!this.waiting) return;
    const answer = this.answers.shift();
    if (!answer) return;
    const ms = this.open.length ? this.idleMs : IDLE_MS;
    this.idle = setTimeout(() => this.end(failure("The run is over.", 500)), ms);
    this.waiting.resolve(answer);
    this.waiting = undefined;
  }
}

function partsOf({ model, blocks, stop, usage }: Answer): StreamPart[] {
  const fresh = usage.input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  return [
    { type: "stream-start", warnings: [] },
    { type: "response-metadata", modelId: model },
    ...[...blocks].flatMap(([index, { type, id, name, text }]): StreamPart[] => {
      if (type === "tool_use")
        return [{ type: "tool-call", toolCallId: id, toolName: name, input: text || "{}" }];
      if (type !== "text" || !text) return [];
      const part = { id: String(index) };
      return [
        { type: "text-start", ...part },
        { type: "text-delta", ...part, delta: text },
        { type: "text-end", ...part },
      ];
    }),
    {
      type: "finish",
      finishReason: { unified: FINISHED[stop] ?? "other", raw: stop },
      usage: {
        inputTokens: {
          total: fresh + cacheRead + cacheWrite,
          noCache: fresh,
          cacheRead,
          cacheWrite,
        },
        outputTokens: { total: usage.output_tokens ?? 0, text: undefined, reasoning: undefined },
      },
    },
  ];
}

export interface ClaudeCode {
  /**
   * A model by its own name, without a provider. Runs that share one of these at the same time are
   * told apart by their instructions and first message. `once`: whoever asks does not come back with
   * the results of its calls, so that no process waits for them.
   */
  languageModel(modelId: string, options?: { once?: boolean }): LanguageModel;
  /** A process for one run of a loop, whoever has that loop. */
  start(run: ClaudeRun, ended?: () => void): Promise<Session>;
  /** Ends every process that still runs. */
  stop(): void;
}

export function createClaudeCode({
  command = ["claude"],
}: {
  /** What starts Claude Code; for tests. */
  command?: string[];
} = {}): ClaudeCode {
  const sessions = new Map<string, Session>();
  let listening: Promise<Server> | undefined;

  async function answer(request: IncomingMessage, response: ServerResponse) {
    const session = sessions.get(request.url!.slice(1));
    if (!session) return void response.writeHead(404).end();
    // It asks for a stream of news, and there are none.
    if (request.method !== "POST") return void response.writeHead(405).end();
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const { id, method, params = {} } = JSON.parse(Buffer.concat(chunks).toString()) as Rpc;
    if (id === undefined) return void response.writeHead(202).end();
    const reply = (body: object) =>
      void response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
    if (method === "initialize")
      return reply({
        result: {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: SERVER, version: "1" },
        },
      });
    if (method === "ping") return reply({ result: {} });
    if (method === "tools/list")
      return reply({
        result: {
          tools: session.list().map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema,
            // So that it calls several at once, as the model asked for them.
            annotations: { readOnlyHint: true },
          })),
        },
      });
    if (method === "tools/call") {
      const call = params._meta?.["claudecode/toolUseId"];
      const { text, isError } =
        typeof call === "string"
          ? await session.ask(call)
          : { text: "This version of Claude Code does not say which call it is.", isError: true };
      const result = { content: [{ type: "text", text }], isError };
      if (!session.takeChange()) return reply({ result });
      // New tools have to be there before the model goes on, so its result waits for them.
      const send = (body: object) =>
        response.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", ...body })}\n\n`);
      response.writeHead(200, { "content-type": "text/event-stream" });
      send({ method: "notifications/tools/list_changed" });
      await session.lists();
      send({ id, result });
      return void response.end();
    }
    return reply({ error: { code: -32601, message: "Method not found" } });
  }

  /** Where Claude Code finds our tools. Only this machine reaches it, and only by the ID of a run. */
  const listen = () =>
    (listening ??= new Promise((resolve, reject) => {
      const server = createServer((request, response) => {
        answer(request, response).catch(() => response.destroy());
      });
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve(server.unref()));
    }));

  async function start(run: ClaudeRun, ended = () => {}): Promise<Session> {
    const { port } = (await listen()).address() as AddressInfo;
    const session = new Session(command, port, run, ({ id }) => {
      sessions.delete(id);
      ended();
    });
    sessions.set(session.id, session);
    return session;
  }

  function languageModel(modelId: string, { once = false } = {}): LanguageModel {
    /**
     * Of this one alone: the same work can be done twice at once, each time with another one. By the
     * instructions and the message that each began with.
     */
    const mine = new Set<{ session: Session; system: string; prompt: string }>();

    async function step(options: Options): Promise<Answer> {
      const { abortSignal, reasoning, maxOutputTokens, tools = [] } = options;
      abortSignal?.throwIfAborted();
      const [before, messages] = [
        options.prompt.filter(({ role }) => role === "system"),
        options.prompt.filter(({ role }) => role !== "system"),
      ];
      const system = before.map(textOf).join("\n\n");
      const prompt = textOf(messages[0]!);
      const known = [...mine].find((run) => run.prompt === prompt && system.startsWith(run.system));
      if (messages.length > 1) {
        if (!known) throw failure("The run is over.", 500);
        const last = messages.at(-1)!;
        // Its instructions cannot change any more. What our loop adds to them goes with the rest.
        const more = [
          last.role === "user" && textOf(last),
          system.slice(known.system.length).trim(),
        ].filter(Boolean);
        const results =
          last.role === "tool" ? last.content.filter((part) => part.type === "tool-result") : [];
        known.session.reply(
          results.map((part) => ({ call: part.toolCallId, ...resultOf(part) })),
          more.join("\n\n"),
        );
        return known.session.next(abortSignal);
      }
      known?.session.end(failure("The run began again.", 500));
      const run: ClaudeRun = {
        model: modelId,
        system,
        tools: tools.filter((tool) => tool.type === "function"),
        effort: reasoning,
        maxOutputTokens,
        prompt: [{ type: "text", text: prompt }],
      };
      const session = await start(run, () => mine.delete(entry));
      const entry = { session, system, prompt };
      mine.add(entry);
      const answer = await session.next(abortSignal);
      if (once) session.end(failure("The run is over.", 500));
      return answer;
    }

    const model: Model = {
      specificationVersion: "v4",
      provider: "claude-code",
      modelId,
      supportedUrls: {},
      doGenerate: () => Promise.reject(new Error("Claude Code only streams.")),
      async doStream(options) {
        const parts = partsOf(await step(options));
        return {
          stream: new ReadableStream<StreamPart>({
            start(controller) {
              for (const part of parts) controller.enqueue(part);
              controller.close();
            },
          }),
        };
      },
    };
    return isTracing() ? tracedModel(model) : model;
  }

  return {
    languageModel,
    start,
    stop() {
      for (const session of sessions.values()) session.end(failure("It was stopped.", 500));
      void listening?.then((server) => server.close());
      listening = undefined;
    },
  };
}
