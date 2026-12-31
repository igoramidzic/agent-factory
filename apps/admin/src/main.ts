/**
 * Starts the admin app on this machine. `--build` builds its pages first, and `--dev` serves them
 * from their source. In a deployment the service of the chats serves it instead.
 */

import { Database, databaseOf } from "@af/admin-api";
import { loadDotEnv } from "@af/core";
import { createApp } from "./server/app";
import { ChatEvaluator } from "./server/chat-evaluations";
import { Evaluations } from "./server/evaluations";
import { Job } from "./server/job";
import { buildPages, serveBuiltPages, serveSource } from "./server/pages";
import { loadSettings } from "./server/settings";

// What this app starts reads `.env` itself. What stands there now may have changed by then.
const env = { ...process.env };
loadDotEnv();
const settings = loadSettings();
const database = new Database(settings);
const job = new Job(settings, { env });
const evaluations = new Evaluations(settings, { env });
const evaluator = new ChatEvaluator(settings, { env });
const app = createApp({ settings, database, job, evaluations, evaluator });
if (process.argv.includes("--build")) await buildPages();
if (process.argv.includes("--dev")) await serveSource(app);
else serveBuiltPages(app);

app.addHook("onClose", async () => {
  // They would go on without anybody who could stop them.
  await Promise.all([job.stop(), evaluations.stop(), evaluator.stop()]);
  await database.close();
});
// Ctrl-C can come twice: from the terminal, and from whoever started this process. The second must
// not end the app before what it started has ended.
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
    `Database: ${Object.values(databaseOf(settings)).filter(Boolean).join(" on ")}\nCtrl-C stops it.\n`,
);
