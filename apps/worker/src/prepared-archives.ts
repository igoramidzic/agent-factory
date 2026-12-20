import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { writeFile } from "node:fs/promises";
import { gcpAccessToken } from "@af/db";

/** The worker never extracts a guest archive. Its only consumers are Cloud Run
 * sandboxes created from the exact template, owner and preparation policy. */
export interface PreparedArchives {
  read(key: string, path: string, signal?: AbortSignal): Promise<boolean>;
  write(key: string, path: string, signal?: AbortSignal): Promise<void>;
}
const maxBytes = 256 * 1024 * 1024;
export function preparedArchives(
  bucket: string,
  namespace: string,
  ttlMs: number,
  token = gcpAccessToken(),
  request = fetch,
): PreparedArchives {
  const name = (key: string) =>
    "prepared-v1%2F" +
    createHash("sha256")
      .update(JSON.stringify([namespace, key]))
      .digest("hex") +
    ".tar";
  const options = async (signal?: AbortSignal): Promise<RequestInit> => ({
    headers: { authorization: "Bearer " + (await token()) },
    redirect: "error",
    signal: AbortSignal.any([AbortSignal.timeout(30000), ...(signal ? [signal] : [])]),
  });
  return {
    async read(key, path, signal) {
      const url = "https://storage.googleapis.com/storage/v1/b/" + bucket + "/o/" + name(key);
      const opts = await options(signal);
      const meta = await request(url + "?fields=timeCreated,generation,size", opts);
      if (!meta.ok) {
        await meta.body?.cancel();
        return false;
      }
      const { timeCreated, generation, size } = (await meta.json()) as Record<string, string>;
      const age = Date.now() - Date.parse(timeCreated ?? "");
      const length = Number(size);
      if (
        !(age >= 0 && age < ttlMs && length > 0 && length <= maxBytes) ||
        !generation ||
        !/^\d+$/.test(generation)
      )
        return false;
      const obj = await request(url + "?alt=media&generation=" + generation, opts);
      if (
        !obj.ok ||
        Number(obj.headers.get("content-length")) !== length ||
        obj.headers.has("content-encoding")
      ) {
        await obj.body?.cancel();
        return false;
      }
      const bytes = await obj.bytes();
      if (bytes.length !== length) return false;
      await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      return true;
    },
    async write(key, path, signal) {
      const body = await openAsBlob(path, { type: "application/octet-stream" });
      if (!body.size || body.size > maxBytes) return;
      // Immutable for the object's lifetime. Only bucket lifecycle rules remove it.
      const res = await request(
        "https://storage.googleapis.com/upload/storage/v1/b/" +
          bucket +
          "/o?uploadType=media&ifGenerationMatch=0&name=" +
          name(key),
        {
          ...(await options(signal)),
          method: "POST",
          body,
        },
      );
      await res.body?.cancel();
      if (!res.ok && res.status !== 412) throw Error("Prepared cache write failed");
    },
  };
}
