/**
 * Starts the admin app on this machine so that it follows its source: Vite updates the pages, and a
 * change to the code of the server starts that again.
 */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { keepFresh } from "./server/fresh";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const packages = here("../../../packages");

const app = keepFresh(
  [process.execPath, ...process.execArgv, here("main.ts"), "--dev"],
  [
    here("main.ts"),
    here("server"),
    ...readdirSync(packages)
      .map((name) => join(packages, name, "src"))
      .filter((folder) => existsSync(folder)),
  ],
);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => app.stop(signal));
process.exit(await app.ended);
