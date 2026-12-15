import { generateKeyPairSync, sign } from "node:crypto";
import { RUNNER_AUDIENCE } from "@af/core";
import { describe, expect, it } from "vitest";
import { createGoogleRunnerAuth } from "../src/runner-auth";

const NOW = 1_700_000_000_000;
const ACCOUNT = "factory@project.iam.gserviceaccount.com";
const google = generateKeyPairSync("rsa", { modulusLength: 2048 });
const someoneElse = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...google.publicKey.export({ format: "jwk" }), kid: "key-1" };

function token(claims: Record<string, unknown> = {}, key = google.privateKey, alg = "RS256") {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signed = `${encode({ alg, kid: "key-1" })}.${encode({
    iss: "https://accounts.google.com",
    aud: RUNNER_AUDIENCE,
    exp: NOW / 1000 + 3600,
    email: ACCOUNT,
    email_verified: true,
    ...claims,
  })}`;
  return `${signed}.${sign("RSA-SHA256", Buffer.from(signed), key).toString("base64url")}`;
}

describe("a runner's Google identity", () => {
  const auth = createGoogleRunnerAuth({
    account: () => Promise.resolve(ACCOUNT),
    fetch: () => Promise.resolve(Response.json({ keys: [jwk] })),
    now: () => NOW,
  });

  it("lets in the service account, and says who that is", async () => {
    await expect(auth.check(token())).resolves.toBeUndefined();
    expect(await auth.prepare()).toBe(ACCOUNT);
  });

  it.each([
    ["nothing", undefined, "No runner token"],
    ["something else", "af_token", "not an identity token"],
    ["another signer", token({}, someoneElse.privateKey), "signature"],
    ["another algorithm", token({}, google.privateKey, "none"), "RS256"],
    ["another audience", token({ aud: "https://elsewhere.example" }), "someone else"],
    ["another issuer", token({ iss: "https://evil.example" }), "not Google's"],
    ["an old token", token({ exp: NOW / 1000 - 3600 }), "expired"],
    ["another account", token({ email: "x@y.z" }), "runs as x@y.z"],
    ["an unverified address", token({ email_verified: false }), "this service takes runners"],
  ])("refuses %s", async (_what, value, message) => {
    await expect(auth.check(value)).rejects.toThrow(message);
  });

  it("says what to do when Google's keys cannot be had, and asks again later", async () => {
    let reachable = false;
    const later = createGoogleRunnerAuth({
      account: () => Promise.resolve(ACCOUNT),
      fetch: () =>
        reachable
          ? Promise.resolve(Response.json({ keys: [jwk] }))
          : Promise.reject(new TypeError("fetch failed")),
      now: () => NOW,
    });
    await expect(later.check(token())).rejects.toMatchObject({ status: 503 });
    await expect(later.prepare()).rejects.toThrow("AF_RUNNER_TOKEN");
    reachable = true;
    await expect(later.check(token())).resolves.toBeUndefined();
  });
});
