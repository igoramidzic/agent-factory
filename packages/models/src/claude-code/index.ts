/**
 * Claude through the Claude Code that is installed on this machine, on the plan of whoever is signed
 * in to it. It is for work that a person starts for themselves here, such as evaluations. It is not
 * among the providers of the registry, so that no service can offer it to others.
 *
 * Claude Code signs in by itself. Nothing here reads its credentials.
 *
 * It runs a loop of its own, and so do we. So each of our runs is one process: it asks for our tools
 * over MCP, and each call waits here until our loop comes back with its result in the next request.
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { LanguageModel } from "@af/core";
import { claudeModel } from "./model";
import { failure, Session, type ClaudeRun } from "./session";
import { serveTools } from "./tools-server";

export interface ClaudeCode {
  /**
   * A model by its own name, without a provider. Runs that share one of these at the same time are
   * told apart by their instructions and first message. `once`: whoever asks does not come back with
   * the results of its calls, so that no process waits for them.
   */
  languageModel(modelId: string, options?: { once?: boolean }): LanguageModel;
  /** A process for one run of a loop, whoever has that loop. */
  start(run: ClaudeRun, ended?: () => void): Promise<Session>;
  /** Ends every process that still runs. */
  stop(): void;
}

export function createClaudeCode({
  command = ["claude"],
}: {
  /** What starts Claude Code; for tests. */
  command?: string[];
} = {}): ClaudeCode {
  const sessions = new Map<string, Session>();
  let listening: Promise<Server> | undefined;

  /** Where Claude Code finds our tools. Only this machine reaches it, and only by the ID of a run. */
  const listen = () =>
    (listening ??= new Promise((resolve, reject) => {
      const server = createServer((request, response) => {
        const session = sessions.get(request.url!.slice(1));
        if (!session) return void response.writeHead(404).end();
        serveTools(session, request, response).catch(() => response.destroy());
      });
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve(server.unref()));
    }));

  async function start(run: ClaudeRun, ended = () => {}): Promise<Session> {
    const { port } = (await listen()).address() as AddressInfo;
    const session = new Session(command, port, run, ({ id }) => {
      sessions.delete(id);
      ended();
    });
    sessions.set(session.id, session);
    return session;
  }

  return {
    languageModel: (modelId, { once = false } = {}) => claudeModel(start, modelId, once),
    start,
    stop() {
      for (const session of sessions.values()) session.end(failure("It was stopped.", 500));
      void listening?.then((server) => server.close());
      listening = undefined;
    },
  };
}
