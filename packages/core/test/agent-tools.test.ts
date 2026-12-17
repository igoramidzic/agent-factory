import { beforeEach, expect, it, vi } from "vitest";
import { bashTool, editFileTool, readFileTool, writeFileTool } from "../src/agent/tools";
import type { Sandbox } from "../src/ports/sandbox";
import { LocalSandboxProvider } from "../src/testing";

let sandbox: Sandbox;
beforeEach(async () => {
  sandbox = await new LocalSandboxProvider().create();
  return () => sandbox.destroy();
});

it("reads numbered windows, marks omitted lines and refuses binary content", async () => {
  const read = readFileTool(sandbox);
  const path = "src/file";
  await writeFileTool(sandbox).run({ path, content: "first\nsecond\nthird" });
  expect(await read.run({ path, start_line: 2, max_lines: 1 })).toEqual({
    content: "2\tsecond\n[1 more lines]",
  });
  expect(await read.run({ path, start_line: null, max_lines: null })).toEqual({
    content: "1\tfirst\n2\tsecond\n3\tthird",
  });
  await sandbox.writeFile(path, new Uint8Array([65, 0, 66]));
  expect(await read.run({ path, start_line: null, max_lines: null })).toMatchObject({
    isError: true,
    content: "Binary file; not shown.",
  });
});

it("leaves ambiguous and missing edits untouched and treats replacement text literally", async () => {
  const edit = editFileTool(sandbox);
  const path = "price.txt";
  await sandbox.writeFile(path, "red red blue");
  const change = (old_text: string, replace_all = false) =>
    edit.run({ path, old_text, new_text: "$&", replace_all });
  for (const text of ["red", "", "missing"]) {
    expect(await change(text)).toMatchObject({ isError: true });
    expect(Buffer.from(await sandbox.readFile(path)).toString()).toBe("red red blue");
  }
  await change("blue");
  expect(Buffer.from(await sandbox.readFile(path)).toString()).toBe("red red $&");
  await change("red", true);
  expect(Buffer.from(await sandbox.readFile(path)).toString()).toBe("$& $& $&");
});

it("bounds command timeouts and includes error output in the model's response", async () => {
  const exec = vi
    .spyOn(sandbox, "exec")
    .mockResolvedValue({ stdout: "", stderr: "incomplete", timedOut: true, exitCode: 124 });
  const bash = bashTool(sandbox, { maxTimeoutSeconds: 30 });
  const { signal } = new AbortController();
  expect(await bash.run({ command: "slow", timeout_seconds: 999 }, signal)).toEqual({
    content: "exit code: 124 (timed out after 30s)\n\nstderr:\nincomplete",
    isError: true,
  });
  expect(exec).toHaveBeenCalledWith("slow", { timeoutMs: 30000, signal });
  await bash.run({ command: "zero", timeout_seconds: 0 });
  expect(exec).toHaveBeenCalledWith("zero", { timeoutMs: 1000 });
});
