/**
 * The neutral tool set every coding harness converges on: shell, read, write, edit.
 * Each maps directly onto the sandbox port.
 */

import path from "node:path";
import { z } from "zod";
import type { JsonSchema, ToolSpec } from "../ports/model";
import type { Sandbox } from "../ports/sandbox";
import type { AgentTool } from "./loop";

const MAX_TOOL_OUTPUT = 24_000;

/** Keep the head and the tail; the middle of a long log is rarely what matters. */
export function truncateMiddle(text: string, max = MAX_TOOL_OUTPUT): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.4);
  const tail = max - head;
  const dropped = text.length - max;
  return `${text.slice(0, head)}\n\n[... ${dropped} characters omitted ...]\n\n${text.slice(-tail)}`;
}

/** JSON Schema for a tool's input, in the strict form model providers accept. */
export function toolSpec(name: string, description: string, schema: z.ZodType): ToolSpec {
  const { $schema: _ignored, ...inputSchema } = z.toJSONSchema(schema) as JsonSchema;
  return { name, description, inputSchema };
}

/** Resolve a model-supplied path inside the workspace; reject anything that escapes it. */
export function resolveInWorkdir(workdir: string, requested: string): string {
  const resolved = path.posix.resolve(workdir, requested);
  const relative = path.posix.relative(workdir, resolved);
  if (relative.startsWith("..") || path.posix.isAbsolute(relative)) {
    throw new Error(`Path "${requested}" is outside the workspace.`);
  }
  return resolved;
}

const bashInput = z.object({
  command: z.string().describe("Shell command, run with bash from the repository root."),
  timeout_seconds: z
    .number()
    .int()
    .nullable()
    .describe("Kill the command after this many seconds. Null for the default of 120."),
});

export function bashTool(
  sandbox: Sandbox,
  options: { maxTimeoutSeconds?: number } = {},
): AgentTool {
  const maxTimeout = options.maxTimeoutSeconds ?? 900;
  const tool: AgentTool<z.infer<typeof bashInput>> = {
    spec: toolSpec(
      "bash",
      "Run a shell command in the repository workspace and return its exit code and output. Each call is a fresh shell: `cd` and exported variables do not carry over. Use it to explore (ls, grep, git log), build, and run tests. Long output is truncated in the middle.",
      bashInput,
    ),
    schema: bashInput,
    describe: (input) => input.command.split("\n")[0]?.slice(0, 200) ?? "",
    async run(input) {
      const seconds = Math.min(Math.max(input.timeout_seconds ?? 120, 1), maxTimeout);
      const result = await sandbox.exec(input.command, { timeoutMs: seconds * 1000 });
      const parts = [
        `exit code: ${result.exitCode}${result.timedOut ? ` (timed out after ${seconds}s)` : ""}`,
      ];
      if (result.stdout.trim()) parts.push(`stdout:\n${result.stdout.trimEnd()}`);
      if (result.stderr.trim()) parts.push(`stderr:\n${result.stderr.trimEnd()}`);
      return { content: truncateMiddle(parts.join("\n\n")), isError: result.exitCode !== 0 };
    },
  };
  return tool;
}

const readInput = z.object({
  path: z.string().describe("File path relative to the repository root."),
  start_line: z.number().int().nullable().describe("First line to return, 1-based. Null for 1."),
  max_lines: z.number().int().nullable().describe("How many lines to return. Null for 800."),
});

export function readFileTool(sandbox: Sandbox): AgentTool {
  const tool: AgentTool<z.infer<typeof readInput>> = {
    spec: toolSpec(
      "read_file",
      "Read a text file from the workspace. Returns numbered lines so you can cite and edit precisely.",
      readInput,
    ),
    schema: readInput,
    describe: (input) => input.path,
    async run(input) {
      const target = resolveInWorkdir(sandbox.workdir, input.path);
      const bytes = await sandbox.readFile(target);
      if (bytes.includes(0)) return { content: "Binary file; not shown.", isError: true };
      const lines = new TextDecoder().decode(bytes).split("\n");
      const start = Math.max((input.start_line ?? 1) - 1, 0);
      const count = Math.max(input.max_lines ?? 800, 1);
      const slice = lines.slice(start, start + count);
      const body = slice.map((line, index) => `${start + index + 1}\t${line}`).join("\n");
      const more =
        start + count < lines.length ? `\n[${lines.length - start - count} more lines]` : "";
      return { content: truncateMiddle(body + more) };
    },
  };
  return tool;
}

const writeInput = z.object({
  path: z.string().describe("File path relative to the repository root."),
  content: z.string().describe("The complete new contents of the file."),
});

export function writeFileTool(sandbox: Sandbox): AgentTool {
  const tool: AgentTool<z.infer<typeof writeInput>> = {
    spec: toolSpec(
      "write_file",
      "Create a file, or replace its whole contents. Parent directories are created. For a small change to an existing file prefer edit_file.",
      writeInput,
    ),
    schema: writeInput,
    describe: (input) => input.path,
    async run(input) {
      const target = resolveInWorkdir(sandbox.workdir, input.path);
      await sandbox.writeFile(target, input.content);
      return { content: `Wrote ${input.path} (${input.content.length} characters).` };
    },
  };
  return tool;
}

const editInput = z.object({
  path: z.string().describe("File path relative to the repository root."),
  old_text: z.string().describe("Exact text to replace, including whitespace."),
  new_text: z.string().describe("Replacement text."),
  replace_all: z
    .boolean()
    .describe("Replace every occurrence. If false, old_text must occur once."),
});

export function editFileTool(sandbox: Sandbox): AgentTool {
  const tool: AgentTool<z.infer<typeof editInput>> = {
    spec: toolSpec(
      "edit_file",
      "Replace an exact piece of text in an existing file. Fails if old_text is missing, or occurs more than once while replace_all is false.",
      editInput,
    ),
    schema: editInput,
    describe: (input) => input.path,
    async run(input) {
      const target = resolveInWorkdir(sandbox.workdir, input.path);
      const original = new TextDecoder().decode(await sandbox.readFile(target));
      const occurrences = input.old_text === "" ? 0 : original.split(input.old_text).length - 1;
      if (occurrences === 0) {
        return { content: "old_text was not found in the file.", isError: true };
      }
      if (occurrences > 1 && !input.replace_all) {
        return {
          content: `old_text occurs ${occurrences} times. Add surrounding context to make it unique, or set replace_all.`,
          isError: true,
        };
      }
      const updated = input.replace_all
        ? original.split(input.old_text).join(input.new_text)
        : original.replace(input.old_text, () => input.new_text);
      await sandbox.writeFile(target, updated);
      return {
        content: `Edited ${input.path} (${occurrences} replacement${occurrences > 1 ? "s" : ""}).`,
      };
    },
  };
  return tool;
}

export function authorTools(sandbox: Sandbox): AgentTool[] {
  return [bashTool(sandbox), readFileTool(sandbox), writeFileTool(sandbox), editFileTool(sandbox)];
}

/** The reviewer may read and run, not edit. The pipeline restores the workspace afterwards. */
export function reviewerTools(sandbox: Sandbox): AgentTool[] {
  return [bashTool(sandbox), readFileTool(sandbox)];
}
