/** A repository and a model for tests. Nothing here is used in production. */

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  LanguageModelV4CallOptions,
  LanguageModelV4Message,
  LanguageModelV4StreamPart,
} from "@ai-sdk/provider";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import { STEP_DISCARDED } from "../agent/loop";
import type { LanguageModel, ModelRegistry } from "../ports/model";

const execFileAsync = promisify(execFile);

export interface GitFixture {
  /** Path of a local repository usable as a clone URL. */
  path: string;
  /** The first commit. */
  head: string;
  branch: string;
  cleanup(): Promise<void>;
}

/** Runs git in `dir` and returns what it printed. Rejects on failure. */
const git = async (dir: string, ...args: string[]) =>
  (await execFileAsync("git", args, { cwd: dir })).stdout.trim();

async function writeFiles(dir: string, files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dir, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

/** Commit to the fixture's checked-out branch, as a colleague pushing would. */
export async function commitToFixture(
  fixture: Pick<GitFixture, "path">,
  files: Record<string, string>,
  message = "upstream change",
): Promise<string> {
  await writeFiles(fixture.path, files);
  await git(fixture.path, "add", "-A");
  await git(fixture.path, "commit", "--quiet", "-m", message);
  return git(fixture.path, "rev-parse", "HEAD");
}

/** The content of a file on a branch of the fixture, or null when it is not there. */
export async function readFromFixture(
  fixture: GitFixture,
  branch: string,
  file: string,
): Promise<string | null> {
  try {
    return await git(fixture.path, "show", `refs/heads/${branch}:${file}`);
  } catch {
    return null;
  }
}

export async function createGitFixture(files: Record<string, string>): Promise<GitFixture> {
  const dir = await mkdtemp(path.join(tmpdir(), "af-repo-"));
  await git(dir, "init", "--quiet", "--initial-branch=main");
  await git(dir, "config", "user.name", "fixture");
  await git(dir, "config", "user.email", "fixture@example.test");
  const fixture = {
    path: dir,
    branch: "main",
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
  return { ...fixture, head: await commitToFixture(fixture, files, "initial") };
}

/**
 * One assistant turn: text and/or tool calls (ids are assigned for you). `thought` is private
 * thinking, signed by the model that wrote it. `stop` ends the turn as Gemini does at the
 * output limit, or after a tool call it could not write.
 */
export type ScriptedTurn = (
  | { text: string }
  | { thought: string }
  | { tool: string; input: unknown }
  | { stop: "MAX_TOKENS" | "MALFORMED_FUNCTION_CALL" }
)[];

/** One request as the model received it, after the AI SDK's own conversion. */
export interface ScriptedRequest {
  model: string;
  system: string;
  /** The conversation without the system prompt, in the provider-level format. */
  messages: Exclude<LanguageModelV4Message, { role: "system" }>[];
  tools: { name: string }[];
  /** The input schema each tool was declared with, by name. */
  toolSchemas: Record<string, unknown>;
  reasoning?: LanguageModelV4CallOptions["reasoning"];
  maxOutputTokens?: number;
}

/**
 * A model double, served through the AI SDK like a real provider, so tests run the
 * real tool loop. For each new run it asks `script` for the turns to play, given how
 * many runs there have been. A run starts with a prompt, which may continue an
 * earlier conversation.
 */
export class ScriptedModel implements ModelRegistry {
  readonly requests: ScriptedRequest[] = [];
  /** The first request of each run, in order. */
  readonly starts: ScriptedRequest[] = [];
  private pending: ScriptedTurn[] = [];
  private callId = 0;

  constructor(private readonly script: (run: number, request: ScriptedRequest) => ScriptedTurn[]) {}

  languageModel(name: string): LanguageModel {
    return new MockLanguageModelV4({
      provider: "scripted",
      modelId: name,
      doStream: async (options) => ({ stream: this.play(name, options) }),
    });
  }

  private play(
    model: string,
    options: LanguageModelV4CallOptions,
  ): ReadableStream<LanguageModelV4StreamPart> {
    const request: ScriptedRequest = {
      model,
      ...(options.reasoning && { reasoning: options.reasoning }),
      ...(options.maxOutputTokens && { maxOutputTokens: options.maxOutputTokens }),
      system: options.prompt
        .flatMap((message) => (message.role === "system" ? [message.content] : []))
        .join("\n"),
      messages: options.prompt.filter((message) => message.role !== "system"),
      tools: (options.tools ?? []).flatMap((tool) =>
        tool.type === "function" ? [{ name: tool.name }] : [],
      ),
      toolSchemas: Object.fromEntries(
        (options.tools ?? []).flatMap((tool) =>
          tool.type === "function" ? [[tool.name, tool.inputSchema]] : [],
        ),
      ),
    };
    this.requests.push(request);
    if (startsRun(request)) {
      this.starts.push(request);
      // A check without tools can come in the middle of a run, which goes on after it.
      const rest = request.tools.length ? [] : this.pending;
      this.pending = [...this.script(this.starts.length, request), ...rest];
    }
    const turn = this.pending.shift() ?? [{ text: "(script exhausted)" }];
    const parts: LanguageModelV4StreamPart[] = [
      { type: "stream-start", warnings: [] },
      { type: "response-metadata", modelId: model },
    ];
    for (const part of turn) {
      const id = `call_${++this.callId}`;
      if ("text" in part) {
        parts.push(
          { type: "text-start", id },
          { type: "text-delta", id, delta: part.text },
          { type: "text-end", id },
        );
      } else if ("thought" in part) {
        const providerMetadata = { scripted: { signature: model } };
        parts.push(
          { type: "reasoning-start", id },
          { type: "reasoning-delta", id, delta: part.thought },
          { type: "reasoning-end", id, providerMetadata },
        );
      } else if ("tool" in part) {
        parts.push({
          type: "tool-call",
          toolCallId: id,
          toolName: part.tool,
          input: JSON.stringify(part.input),
        });
      }
    }
    const calls = turn.some((part) => "tool" in part);
    const stopped = turn.find((part) => "stop" in part)?.stop;
    parts.push({
      type: "finish",
      finishReason: stopped
        ? { unified: stopped === "MAX_TOKENS" ? "length" : "error", raw: stopped }
        : { unified: calls ? "tool-calls" : "stop", raw: undefined },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 5, text: 5, reasoning: undefined },
      },
    });
    return convertArrayToReadableStream(parts);
  }
}

function textOf(message: ScriptedRequest["messages"][number]): string[] {
  if (message.role !== "user") return [];
  return message.content.flatMap((part) =>
    part.type === "text" && !part.text.startsWith(STEP_DISCARDED) ? [part.text] : [],
  );
}

/** True when the last message is a prompt: not tool results or one of the loop's reminders. */
function startsRun(request: ScriptedRequest): boolean {
  const last = request.messages.at(-1);
  return last !== undefined && textOf(last).length > 0;
}

/** The prompt that started the run a request belongs to. */
export function promptOf(request: ScriptedRequest): string {
  for (const message of [...request.messages].reverse()) {
    const text = textOf(message);
    if (text.length > 0) return text.join("\n");
  }
  return "";
}

/** What was asked in it, without the facts and files that come with the question. */
export const messageOf = (request: ScriptedRequest): string =>
  promptOf(request).split("\nMessage\n").at(-1)!;

/** Whether this asks what the requester's own words allow, not for the next step of the work. */
export const isCheck = (request: Pick<ScriptedRequest, "system">): boolean =>
  request.system.startsWith("Classify user intent");

/** A model that answers every such check with `verdict`, and plays `turns` otherwise. */
export const checking = (verdict: string, turns: ScriptedTurn[]): ScriptedModel =>
  new ScriptedModel((_, request) => (isCheck(request) ? [[{ text: verdict }]] : turns));
