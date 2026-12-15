/**
 * Encryption for the few secrets the database holds on a person's behalf (their
 * source-control token). AES-256-GCM under a key derived from AF_SECRET_KEY, so a
 * copy of the database alone gives nobody access to anyone's account.
 */

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

export interface SecretBox {
  seal(plaintext: string): string;
  /** Null when the value was sealed under another key or has been altered. */
  open(sealed: string): string | null;
}

const VERSION = "v1";
// Not secret: it only separates this use of the key from any other.
const SALT = "agent-factory/secret-box";

export function createSecretBox(secretKey: string): SecretBox {
  const key = scryptSync(secretKey, SALT, 32);
  return {
    seal(plaintext) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return [VERSION, iv, cipher.getAuthTag(), body]
        .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
        .join(".");
    },
    open(sealed) {
      const [version, iv, tag, body] = sealed.split(".");
      if (version !== VERSION || !iv || !tag || body === undefined) return null;
      try {
        // The length is given so that a shortened tag is refused, not checked as far as it goes.
        const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"), {
          authTagLength: 16,
        });
        decipher.setAuthTag(Buffer.from(tag, "base64url"));
        return Buffer.concat([
          decipher.update(Buffer.from(body, "base64url")),
          decipher.final(),
        ]).toString("utf8");
      } catch {
        return null;
      }
    },
  };
}
