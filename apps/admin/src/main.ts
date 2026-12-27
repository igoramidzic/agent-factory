/**
 * Starts the admin app. `--build` builds its pages first, and `--dev` serves them from their source.
 * `--on-dev` shows the dev environment in place of this machine.
 */

import { loadDotEnv } from "@af/core";
import { createApp, databaseOf } from "./server/app";
import { Job } from "./server/codebase-index/job";
import { Database } from "./server/database";
import { buildPages, serveBuiltPages, serveSource } from "./server/pages";
import { loadSettings, onDev } from "./server/settings";

// A run reads `.env` itself. What stands there now may have changed by then.
const env = { ...process.env };
loadDotEnv();
const own = loadSettings();
const settings = process.argv.includes("--on-dev") ? onDev(own) : own;
if (!settings) {
  process.stderr.write(
    "Set AF_ADMIN_DEV_DATABASE_URL in .env to the database of the dev environment. docs/admin.md says how to reach it.\n",
  );
  process.exit(1);
}
const database = new Database(settings);
const job = new Job(settings, { env });
const app = createApp({ settings, database, job });
if (process.argv.includes("--build")) await buildPages();
if (process.argv.includes("--dev")) await serveSource(app);
else serveBuiltPages(app);

app.addHook("onClose", async () => {
  // A run would go on without anybody who could stop it.
  await job.stop();
  await database.close();
});
// Ctrl-C can come twice: from the terminal, and from whoever started this process. The second must
// not end the app before its run has ended.
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => void app.close().then(() => process.exit()));

// Fastify would log each address that it listens on. The lines below say it to a person.
app.log.level = "silent";
try {
  await app.listen({ host: settings.AF_ADMIN_HOST, port: settings.AF_ADMIN_PORT });
} catch (error) {
  if ((error as { code?: string }).code !== "EADDRINUSE") throw error;
  process.stderr.write(
    `Port ${settings.AF_ADMIN_PORT} is in use. Is the admin app running already? Set AF_ADMIN_PORT to use another one.\n`,
  );
  process.exit(1);
}
app.log.level = settings.LOG_LEVEL;
const address = app.server.address();
const port = typeof address === "object" && address ? address.port : settings.AF_ADMIN_PORT;
process.stdout.write(
  `Agent Factory admin: ${settings.AF_ADMIN_URL ?? `http://localhost:${port}`}\n` +
    `${settings.onDev ? "Dev environment, database" : "Database"}: ${Object.values(databaseOf(settings)).filter(Boolean).join(" on ")}\nCtrl-C stops it.\n`,
);
