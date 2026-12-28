import { loadDotEnvAtStart } from "@af/core";
import { startService } from "./service";
import { loadSettings } from "./settings";

loadDotEnvAtStart();
const service = await startService(loadSettings());
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => void service.stop());
