import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";
import { sensitive } from "../file-safety";
import { commitShaSchema, type ExecutionResult } from "../api-contract";
import type { ExecutionUpdate } from "../ports/execution";
import type { Sandbox } from "../ports/sandbox";

type Send = (update: ExecutionUpdate) => Promise<void>;
const elapsed = (start: number) => Math.max(0, Math.round(Date.now() - start));

function safe(line: string) {
  const text = stripVTControlCharacters(line).replace(/[\p{Cc}\p{Cf}]/gu, (c) =>
    c === "\t" ? c : "",
  );
  return sensitive.test(text) ||
    /(?:password|secret|token|api[_-]?key)\s*[:=]\s*\S+|^(?:Error: )?(?:crun|runc|podman|docker|OCI runtime)[\s:]/i.test(
      text,
    )
    ? "[redacted]"
    : text;
}

/** Redact again before persisting any output. */
export function sanitizeExecutionText(text: string) {
  return text.split("\n").map(safe).join("\n").slice(0, text.length);
}

type Stream = "stdout" | "stderr";
// Redact complete lines, even if a multibyte character or a credential
// straddles CLI chunks. Drop oversized lines as a unit.
export function commandLog(send: Send, summary: ExecutionResult, started: number) {
  const buffers = { stdout: "", stderr: "" };
  const decoders = { stdout: new StringDecoder(), stderr: new StringDecoder() };
  const oversized = { stdout: false, stderr: false };
  const failures = { stdout: "", stderr: "" };
  const shortened = { stdout: false, stderr: false };
  const pending = { stdout: "", stderr: "" };
  let count = 0,
    chain = Promise.resolve();
  const flush = () => {
    for (const stream of ["stdout", "stderr"] as const) {
      const text = pending[stream];
      pending[stream] = "";
      if (!text) continue;
      if (count >= 32) {
        summary.truncated = true;
        continue;
      }
      const batch = ++count;
      chain = chain.then(() => send({ phase: "output", stream, text, batch }));
      void chain.catch(() => undefined);
    }
  };
  const timer = setInterval(flush, 180);
  function line(stream: Stream) {
    const text = oversized[stream] ? "[long line omitted]\n" : safe(buffers[stream]) + "\n";
    if (oversized[stream]) summary.truncated = true;
    buffers[stream] = "";
    oversized[stream] = false;
    if (pending[stream].length + text.length > 4096) flush();
    pending[stream] += text;
    if (
      /\b(fail(?:ed|ure)?|error|assertionerror|expected|received|actual|not ok)\b|[✖×]/i.test(
        text,
      ) &&
      failures[stream].length < 1800
    )
      failures[stream] += text.slice(0, 600);
    summary[stream] += text;
    if (summary[stream].length > 8192) {
      summary.truncated = shortened[stream] = true;
      summary[stream] = summary[stream].slice(0, 1000) + summary[stream].slice(-4600);
    }
  }
  return {
    push(stream: Stream, chunk: Uint8Array) {
      summary.timing.firstOutputMs ??= elapsed(started);
      for (const [i, part] of decoders[stream].write(chunk).split("\n").entries()) {
        if (i) line(stream);
        if (part.length + buffers[stream].length > 4000) oversized[stream] = true;
        if (!oversized[stream]) buffers[stream] += part;
      }
    },
    async close() {
      clearInterval(timer);
      for (const stream of ["stdout", "stderr"] as const) {
        buffers[stream] += decoders[stream].end();
        if (buffers[stream] || oversized[stream]) line(stream);
        if (shortened[stream]) {
          const current = summary[stream];
          summary[stream] = [current.slice(0, 1000), failures[stream], current.slice(-4600)]
            .filter(Boolean)
            .join("\n[…]\n")
            .replace(/\p{Cs}/gu, "�");
        }
      }
      flush();
      await chain;
    },
  };
}

/** Unpack one commit's objects, as the provider packed them, and check it out in `cwd`. */
export async function checkoutSnapshot(
  box: Sandbox,
  sha: string,
  bytes: Uint8Array,
  signal?: AbortSignal,
  cwd = ".",
) {
  commitShaSchema.parse(sha);
  const checked = await box.exec(
    `git init -q ${sha.length === 64 ? "--object-format=sha256" : ""} && git config core.hooksPath /dev/null && git unpack-objects -q && echo ${sha} >.git/shallow && git checkout -q --detach ${sha} && git rev-parse HEAD`,
    { stdin: bytes, timeoutMs: 120000, signal, cwd },
  );
  if (checked.exitCode !== 0 || checked.stdout.trim() !== sha) throw new Error("Checkout failed");
}
