/** Server-sent events: one stream of a person's list, and one of each task they have open. */

import { eventsQuerySchema, ROUTES, type TaskUpdate } from "@af/core";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { toEventDto } from "./dto";
import type { EventHub } from "./events";
import { parse, userOf } from "./http";
import type { Service } from "./service";

const HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "private, no-store, no-transform",
  connection: "keep-alive",
  "x-accel-buffering": "no",
};
const BATCH = 500;
/** What a slow reader may be behind. Reconnecting starts with a snapshot. */
const BUFFERED = 1024 * 1024;

/** Where a reconnecting EventSource got to, which beats the query string. */
function resumesAfter(request: FastifyRequest): number | undefined {
  const header = request.headers["last-event-id"];
  const seq = Number(header);
  return header !== undefined && Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined;
}

export function registerStreams(
  api: FastifyInstance,
  { store, ownTask, pingIntervalMs = 15_000 }: Service,
  hub: EventHub,
  /** Closes each stream that is open, for a service that stops. */
  open: Set<() => void>,
) {
  api.get(ROUTES.taskUpdates, async (request, reply) => {
    const userId = userOf(request);
    reply.hijack();
    const response = reply.raw;
    response.writeHead(200, HEADERS);
    const send = (update: TaskUpdate) => {
      const written = response.write(`data: ${JSON.stringify(update)}\n\n`);
      if (!written && response.writableLength > BUFFERED) response.destroy();
    };
    const off = hub.watch({ userId, send, close: () => close() });
    const ping = setInterval(() => response.write(": ping\n\n"), pingIntervalMs);
    const close = () => {
      clearInterval(ping);
      off();
      open.delete(close);
      response.end();
    };
    open.add(close);
    response.once("close", close);
    if (response.destroyed) close();
    else send({ kind: "sync" });
  });

  api.get("/tasks/:id/events/stream", async (request, reply) => {
    const task = await ownTask(request);
    const { after } = parse(eventsQuerySchema.pick({ after: true }), request.query);
    let cursor = resumesAfter(request) ?? after;

    reply.hijack();
    const response = reply.raw;
    response.writeHead(200, HEADERS);
    response.write(": connected\n\n");

    // Mutated from callbacks while the loop below is suspended.
    const stream = { closed: false, dirty: false, wake: null as (() => void) | null };
    const poke = () => {
      stream.dirty = true;
      stream.wake?.();
    };
    const close = () => {
      stream.closed = true;
      poke();
    };
    const unsubscribe = hub.follow(task.id, { userId: userOf(request), wake: poke, close });
    const ping = setInterval(() => response.write(": ping\n\n"), pingIntervalMs);
    open.add(close);
    request.raw.on("close", close);
    // A client that left while the task was looked up closed before anyone listened.
    if (request.raw.destroyed) close();

    try {
      while (!stream.closed) {
        stream.dirty = false;
        for (;;) {
          const events = await store.listEvents(task.id, cursor, BATCH);
          for (const event of events) {
            response.write(
              `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(toEventDto(event))}\n\n`,
            );
            cursor = event.seq;
          }
          if (stream.closed || events.length < BATCH) break;
        }
        if (!stream.closed && !stream.dirty) {
          await new Promise<void>((resolve) => {
            stream.wake = resolve;
          });
          stream.wake = null;
        }
      }
    } catch (error) {
      request.log.error(error, "event stream failed");
    } finally {
      clearInterval(ping);
      unsubscribe();
      open.delete(close);
      response.end();
    }
  });
}
