/** Records what the agent does in Braintrust, for the deployments that set it up. */

import { setTracer, type Env } from "@af/core";
import { Braintrust, type Log } from "./braintrust";
import { createTracer } from "./tracer";

export type TracingSettings = Pick<
  Env,
  | "AF_BRAINTRUST_PROJECT"
  | "AF_BRAINTRUST_CONTENT"
  | "BRAINTRUST_API_KEY"
  | "BRAINTRUST_API_URL"
  | "BRAINTRUST_ORG_NAME"
>;

export interface Tracing {
  /** Logs whether the settings work, once there is a log. Nothing waits for it. */
  check(): void;
  /** Sends what is left, for so long at most. Nothing is recorded after it. */
  stop(ms?: number): Promise<void>;
}

/** Shorter than what platforms give a service that they stop. */
const STOP_MS = 5000;

/** Call it before anything asks for a model. Without a project it does nothing. */
export function startTracing(settings: TracingSettings, service: string, log: Log): Tracing {
  const project = settings.AF_BRAINTRUST_PROJECT;
  if (!project) return { check: () => undefined, stop: () => Promise.resolve() };
  const key = settings.BRAINTRUST_API_KEY;
  if (!key) throw new Error("AF_BRAINTRUST_PROJECT needs BRAINTRUST_API_KEY.");
  const braintrust = new Braintrust(
    { url: settings.BRAINTRUST_API_URL, key, project, organization: settings.BRAINTRUST_ORG_NAME },
    log,
  );
  setTracer(
    createTracer({
      put: (place, row) => braintrust.put(place, row),
      content: settings.AF_BRAINTRUST_CONTENT,
      service,
      broken: (error) =>
        log(
          "warn",
          { error: error instanceof Error ? error.name : typeof error },
          "A trace could not be recorded",
        ),
    }),
  );
  return {
    check: () => void braintrust.check(),
    async stop(ms = STOP_MS) {
      setTracer(null);
      await braintrust.close(ms);
    },
  };
}
