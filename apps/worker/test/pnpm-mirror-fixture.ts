import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { vi } from "vitest";
import { mirrorNetwork } from "../src/pnpm-mirror";

export const hasMirrorImages = Boolean(
  process.env.AF_TEST_SANDBOX_RUNTIME &&
  process.env.AF_TEST_PNPM_FIXTURE &&
  process.env.AF_TEST_PNPM_IMAGE &&
  process.env.AF_TEST_PNPM_BUNDLE,
);
export const digest = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");
export function response(
  bytes: Uint8Array,
  statusCode = 200,
  headers: Record<string, string> = {},
) {
  return Object.assign(Readable.from([bytes]), {
    statusCode,
    headers,
  }) as unknown as IncomingMessage;
}

export async function mirrorFixture(repositoryId: string, data?: { lock: string; bytes: Buffer }) {
  const lock =
    data?.lock ??
    (await readFile(join(process.env.AF_TEST_PNPM_FIXTURE!, "pnpm-lock.yaml"), "utf8"));
  const bytes = data?.bytes ?? (await readFile(process.env.AF_TEST_PNPM_BUNDLE!));
  const dir = await mkdtemp(join(tmpdir(), "pnpm-policy-"));
  const file = join(dir, "policy.json");
  const entry = {
    repositoryId,
    lockSha256: digest(lock),
    url: "https://mirror.example.org/bundles/pnpm.tar.gz",
    sha256: digest(bytes),
  };
  const write = (bundles: unknown[]) =>
    writeFile(file, JSON.stringify({ bundles }), { mode: 0o600 });
  await write([entry]);
  const resolve = vi.spyOn(mirrorNetwork, "resolve").mockResolvedValue(["93.184.216.34"]);
  const request = vi
    .spyOn(mirrorNetwork, "request")
    .mockImplementation(async () => response(bytes));
  return {
    file,
    entry,
    resolve,
    request,
    write,
    async cleanup() {
      request.mockRestore();
      resolve.mockRestore();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
