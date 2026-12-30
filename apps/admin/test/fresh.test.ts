import { existsSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { keepFresh } from "../src/server/fresh";
import { emptyFolder } from "./server";

const fresh = fileURLToPath(new URL("../src/server/fresh.ts", import.meta.url));

/** An app that writes down its starts, and is busy for as long as there is a file `busy`. */
async function running() {
  const source = emptyFolder();
  const notes = emptyFolder();
  const [main, log, busy] = [join(source, "main.ts"), join(notes, "log"), join(notes, "busy")];
  const write = (version: string) =>
    writeFileSync(
      main,
      `import { appendFileSync, existsSync } from "node:fs";
      import { endWhenChanged } from ${JSON.stringify(fresh)};
      const say = (text: string) => appendFileSync(${JSON.stringify(log)}, text);
      endWhenChanged(() => existsSync(${JSON.stringify(busy)}), () => process.exit(), say);
      process.on("SIGTERM", () => process.exit(0));
      say("${version}\\n");`,
    );
  write("one");
  const said: string[] = [];
  const app = keepFresh(
    [process.execPath, "--import", import.meta.resolve("tsx"), main],
    [source],
    (text) => said.push(text),
  );
  onTestFinished(async () => {
    app.stop("SIGKILL");
    await app.ended;
  });
  const lines = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  const logged = (text: string) => expect.poll(lines, { timeout: 20_000 }).toContain(text);
  await logged("one\n");
  return { app, main, busy, write, said, lines, logged };
}

it("starts again with the new code, but not while something is at work", async () => {
  const { app, busy, write, lines, logged } = await running();
  writeFileSync(busy, "");
  write("two");
  await logged("when what it runs now has ended");
  expect(lines()).not.toContain("two\n");
  rmSync(busy);
  await logged("two\n");
  app.stop("SIGTERM");
  expect(await app.ended).toBe(0);
}, 60_000);

it("does not start again when a file is reported that did not change", async () => {
  const { app, main, write, lines, logged } = await running();
  write("two");
  await logged("two\n");
  const { atime, mtime } = statSync(main);
  // The first time may round the time of the file, which counts as a change.
  utimesSync(main, atime, mtime);
  await sleep(2500);
  const before = lines();
  utimesSync(main, atime, mtime);
  await sleep(2500);
  expect(lines()).toBe(before);
  app.stop("SIGTERM");
  expect(await app.ended).toBe(0);
}, 60_000);

it("waits for the next change when the new code does not start", async () => {
  const { app, main, write, said, logged } = await running();
  writeFileSync(main, "process.exit(1);");
  await expect.poll(() => said.join(""), { timeout: 20_000 }).toContain("with the next change");
  write("three");
  await logged("three\n");
  app.stop("SIGTERM");
  expect(await app.ended).toBe(0);
}, 60_000);
