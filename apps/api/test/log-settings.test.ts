import { Writable } from "node:stream";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { logSettings } from "../src/app";

it("writes the severity Google Cloud filters by, beside the fields", async () => {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  const app = Fastify({ logger: { ...logSettings("info"), stream } });
  app.log.debug("hidden");
  app.log.info({ attempt: 1 }, "Chat box started");
  app.log.warn("Chat box did not start");
  await app.close();
  expect(lines.map((line) => JSON.parse(line) as unknown)).toMatchObject([
    { severity: "INFO", level: 30, attempt: 1, msg: "Chat box started" },
    { severity: "WARNING", level: 40, msg: "Chat box did not start" },
  ]);
});
