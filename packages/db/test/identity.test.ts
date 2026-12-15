import { describe, expect, it } from "vitest";
import { gcpIdentityToken, gcpServiceAccountEmail } from "../src/identity";

const jwt = (exp: number) =>
  `h.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.signature`;

describe("the service account's identity", () => {
  it("asks for the audience, keeps the token, and asks again before it expires", async () => {
    const asked: string[] = [];
    let lifetime = 3600;
    const token = gcpIdentityToken("the service", (input) => {
      asked.push(input as string);
      return Promise.resolve(new Response(jwt(Math.floor(Date.now() / 1000) + lifetime)));
    });
    const first = await token();
    expect(await token()).toBe(first);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("/identity?audience=the%20service&format=full");

    lifetime = 60;
    const short = gcpIdentityToken("x", () => {
      asked.push("again");
      return Promise.resolve(new Response(jwt(Math.floor(Date.now() / 1000) + lifetime)));
    });
    await short();
    await short();
    expect(asked.filter((entry) => entry === "again")).toHaveLength(2);
  });

  it("says what to set where there is no metadata server", async () => {
    const nowhere = () => Promise.reject(new Error("ENOTFOUND"));
    await expect(gcpServiceAccountEmail(nowhere)).rejects.toThrow("AF_RUNNER_TOKEN");
  });
});
