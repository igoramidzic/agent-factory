import {
  ApiError,
  ConfigError,
  clearToken,
  createAccountClient,
  createClient,
  resolveConfig,
  renderCatalog,
  renderQuestion,
  renderTaskDetail,
  renderTaskList,
  resolveConnection,
  resolveCredentials,
  writeConfigFile,
  isTerminalStatus,
  listAllEvents,
  type AgentFactoryClient,
} from "@af/client";
import type { CreateTaskRequest } from "@af/core";
import { Command, InvalidArgumentError } from "commander";
import { connectRepos, defaultAccountIo, deviceLogin, repoCount } from "./account";
import { UsageError } from "./errors";
import { followUpHint, replyHint } from "./hints";
import { resolveTaskId } from "./ids";
import { parseReply } from "./reply";
import { createPromptIo } from "./prompt";
import { runSession, type StartWith } from "./session";
import { createTerminal } from "./terminal";
import { promptForReply, watchTask, type Terminal } from "./watch";

function parseInteger(min: number, max: number) {
  return (value: string): number => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new InvalidArgumentError(`must be an integer from ${min} to ${max}.`);
    }
    return n;
  };
}

/** The interactive chat, in this terminal. */
async function chat(client: AgentFactoryClient, start: StartWith): Promise<void> {
  const term = createTerminal({ time: true });
  await runSession(
    {
      client,
      ctx: term.ctx,
      io: createPromptIo(term.ctx.style),
      connectRepos: async (out, signal) =>
        connectRepos(
          createAccountClient(await resolveCredentials()),
          { ...defaultAccountIo, out },
          {
            browser: true,
            wait: true,
            signal,
            waitingLine: "Waiting for your choice; carry on meanwhile.",
          },
        ),
    },
    start,
  );
}

/** `90m`, `12h`, `7d` or `2w` as milliseconds. */
export function parseAge(value: string): number {
  const match = /^(\d+)\s*([mhdw])$/i.exec(value.trim());
  if (!match) throw new UsageError(`"${value}" is not an age. Examples: 90m, 12h, 7d, 2w.`);
  const unit = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[
    match[2]!.toLowerCase() as "m" | "h" | "d" | "w"
  ];
  return Number(match[1]) * unit;
}

/**
 * Delete a task. One that is running is cancelled first, and deleted once its
 * worker has let go of it.
 */
export async function deleteStopped(
  client: Pick<AgentFactoryClient, "deleteTask" | "cancel" | "getTask">,
  id: string,
  wait: { tries: number; delayMs: number } = { tries: 45, delayMs: 2_000 },
): Promise<void> {
  try {
    return await client.deleteTask(id);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409) throw error;
  }
  await client.cancel(id);
  for (let attempt = 0; attempt < wait.tries; attempt++) {
    if ((await client.getTask(id)).status !== "running") return client.deleteTask(id);
    await new Promise((resolve) => setTimeout(resolve, wait.delayMs));
  }
  throw new Error("it is still stopping; try again in a moment");
}

const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

async function connect(): Promise<AgentFactoryClient> {
  return createClient(await resolveConnection());
}

/** A factory on this machine with no sign-in answers without a token. */
async function withoutSignIn(baseUrl: string): Promise<AgentFactoryClient | null> {
  const client = createClient({ baseUrl });
  try {
    await client.me();
    return client;
  } catch {
    return null;
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8").trim();
}

/** Runs `fn` with a signal that fires on Ctrl-C, so watching can detach instead of dying. */
async function withSigint<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  process.on("SIGINT", onSigint);
  try {
    return await fn(controller.signal);
  } finally {
    process.off("SIGINT", onSigint);
  }
}

/**
 * The browser sign-in, saved to the config file. A first sign-in with nothing to work
 * on carries straight on to choosing repositories unless `connect` is off.
 * Null when the person stopped it.
 */
async function signIn(
  baseUrl: string,
  opts: { browser: boolean; connect: boolean },
): Promise<{ token: string; repos: number; firstChoice: boolean } | null> {
  const granted = await withSigint((signal) =>
    deviceLogin(createAccountClient({ baseUrl }), defaultAccountIo, {
      browser: opts.browser,
      signal,
    }),
  );
  if (!granted) return null;
  await writeConfigFile({ apiUrl: baseUrl, token: granted.token });
  const { user, connection, token } = granted;
  console.log(`Signed in as ${user.displayName} (${connection.login}) at ${baseUrl}`);
  if (connection.repos > 0 || !opts.connect) {
    return { token, repos: connection.repos, firstChoice: false };
  }
  // A first sign-in is not finished until there is something to work on.
  console.log("");
  const account = createAccountClient({ baseUrl, token });
  const chosen = await withSigint((signal) =>
    connectRepos(account, defaultAccountIo, { browser: opts.browser, wait: true, signal }),
  );
  return { token, repos: chosen.repos, firstChoice: true };
}

/**
 * Bare `af` in a terminal: a client that is signed in, signing in first (after the
 * person presses Enter) when there is no saved login or it no longer works.
 * Null when they chose not to.
 */
async function connectOrSignIn(term: Terminal): Promise<AgentFactoryClient | null> {
  const { baseUrl, token } = await resolveConfig();
  if (token) {
    const client = createClient({ baseUrl, token });
    try {
      await client.me();
      return client;
    } catch (error) {
      // Anything but a refused login (the server is down, say) is the chat's to report.
      if (!(error instanceof ApiError && error.status === 401)) return client;
      term.out("Your saved login no longer works.");
    }
  } else {
    const local = await withoutSignIn(baseUrl);
    if (local) return local;
    term.out(term.ctx.style.bold("Welcome to Agent Factory."));
    term.out("You are not signed in yet.");
  }
  const answer = await term.ask(
    "Press Enter to sign in with GitHub in your browser (Ctrl-C to quit) ",
  );
  if (answer === null) return null;
  term.out("");
  const signedIn = await signIn(baseUrl, { browser: true, connect: true });
  if (!signedIn) return null;
  if (signedIn.repos === 0) {
    term.out("No repositories connected yet. Run `af connect` when you are ready to choose some.");
    return null;
  }
  term.out(`${repoCount(signedIn.repos)} connected.`);
  term.out("");
  return createClient({ baseUrl, token: signedIn.token });
}

export function buildProgram(): Command {
  const program = new Command("af")
    .description(
      "Agent Factory: submit coding tasks to background agents and follow them. Run `af` alone for a chat.",
    )
    .showHelpAfterError()
    .exitOverride()
    .usage("[options] [command]")
    .argument("[command]")
    .action(async (unknown: string | undefined) => {
      if (unknown) throw new UsageError(`Unknown command "${unknown}". See af --help.`);
      // Bare `af`: the chat, where a typed line starts, steers or answers a task.
      const term = createTerminal({ time: false });
      if (!term.interactive) {
        program.outputHelp();
        return;
      }
      const client = await connectOrSignIn(term);
      if (client) await chat(client, { kind: "none" });
    });

  program
    .command("login")
    .description("Sign in through your browser and save the login to ~/.config/agent-factory")
    .option("--url <url>", "API base URL")
    .option(
      "--token <token>",
      "an API token from the operator, or your GitLab access token where the factory signs in with those (or pipe it on stdin)",
    )
    .option("--no-browser", "do not open the browser; just print the address")
    .option("--no-connect", "sign in only; do not go on to choosing repositories")
    .action(async (opts: { url?: string; token?: string; browser: boolean; connect: boolean }) => {
      let token = opts.token;
      if (!token && !process.stdin.isTTY) token = await readStdin();
      const { baseUrl } = await resolveConfig({ apiUrl: opts.url });
      if (token) {
        token = token.trim();
        // Not one of the factory's own tokens: a GitLab access token, which a
        // factory with GitLab sign-in exchanges for one.
        if (!token.startsWith("af_")) {
          const exchanged = await createAccountClient({ baseUrl }).gitlabLogin(token);
          token = exchanged.token;
          console.log(`GitLab says you are ${exchanged.login}.`);
        }
        const { user } = await createClient({ baseUrl, token }).me();
        const file = await writeConfigFile({ apiUrl: baseUrl, token });
        console.log(`Logged in as ${user.displayName} <${user.email}> at ${baseUrl}`);
        console.log(`Saved to ${file}`);
        return;
      }
      const signedIn = await signIn(baseUrl, opts);
      if (!signedIn) return;
      if (signedIn.repos > 0) {
        console.log(
          signedIn.firstChoice
            ? `${repoCount(signedIn.repos)} connected. Run \`af\` to start.`
            : `${repoCount(signedIn.repos)} connected. Run \`af\` to start, or \`af connect\` to change them.`,
        );
      } else {
        console.log(
          opts.connect
            ? "No repositories connected yet. Run `af connect` when you are ready to choose some."
            : "No repositories connected yet. Run `af connect` to choose which ones Agent Factory may work on.",
        );
      }
    });

  program
    .command("connect")
    .description("Choose which of your repositories Agent Factory may work on")
    .option("--no-browser", "do not open the browser; just print the address")
    .option("--no-wait", "re-read your current choice and return")
    .action(async (opts: { browser: boolean; wait: boolean }) => {
      const account = createAccountClient(await resolveCredentials());
      const connection = await withSigint((signal) =>
        connectRepos(account, defaultAccountIo, { browser: opts.browser, wait: opts.wait, signal }),
      );
      console.log(
        `${repoCount(connection.repos)} connected as ${connection.login}. List them with \`af repos\`.`,
      );
    });

  program
    .command("logout")
    .description("Revoke this login and forget it")
    .action(async () => {
      const { baseUrl, token } = await resolveConfig();
      if (token) {
        // Forgetting the login locally must work even when the server cannot be told.
        await createAccountClient({ baseUrl, token })
          .logout()
          .catch(() => undefined);
      }
      console.log((await clearToken()) ? "Logged out." : "There was no saved login.");
    });

  program
    .command("whoami")
    .description("Show the authenticated user")
    .option("--json", "print JSON")
    .action(async (opts: { json?: boolean }) => {
      const client = await connect();
      const me = await client.me();
      if (opts.json) return print(me);
      const { baseUrl } = await resolveConfig();
      console.log(
        `${me.user.displayName} <${me.user.email}>${me.user.isAdmin ? " (admin)" : ""} at ${baseUrl}`,
      );
    });

  program
    .command("repos")
    .description("List the TLAs and repos you can submit tasks to")
    .option("--json", "print JSON")
    .action(async (opts: { json?: boolean }) => {
      const catalog = await (await connect()).catalog();
      if (opts.json) return print(catalog);
      for (const line of renderCatalog(catalog, createTerminal({ time: false }).ctx))
        console.log(line);
    });

  program
    .command("submit")
    .description("Create a task and follow it")
    .argument("<text...>", "what you want done, in plain language")
    .option("--tla <key>", "three-letter area key")
    .option("--repo <name>", "repo name or alias")
    .option("--base <branch>", "base branch")
    .option("--max-rounds <n>", "maximum review rounds (1-10)", parseInteger(1, 10))
    .option("--pr <number>", "work on this existing pull request", parseInteger(1, 2_147_483_647))
    .option("--no-watch", "print the task id and return")
    .action(
      async (
        text: string[],
        opts: {
          tla?: string;
          repo?: string;
          base?: string;
          maxRounds?: number;
          pr?: number;
          watch: boolean;
        },
      ) => {
        const client = await connect();
        const term = createTerminal({ time: true });
        const request: CreateTaskRequest = {
          prompt: text.join(" "),
          ...(opts.tla ? { tla: opts.tla } : {}),
          ...(opts.repo ? { repo: opts.repo } : {}),
          ...(opts.base ? { baseBranch: opts.base } : {}),
          ...(opts.maxRounds ? { maxReviewRounds: opts.maxRounds } : {}),
          ...(opts.pr ? { pr: opts.pr } : {}),
        };
        if (opts.watch && term.interactive) {
          await chat(client, { kind: "submit", request });
          return;
        }
        const task = await client.createTask(request);
        console.log(`Task ${task.id}`);
        if (!opts.watch) return;
        await withSigint((signal) => watchTask(client, task.id, term, { fromStart: true, signal }));
      },
    );

  program
    .command("resume")
    .aliases(["chat", "attach"])
    .description("Reattach to a conversation: recent history, then keep talking to the task")
    .argument("[id]", "task id or unique prefix (6+ characters); omit to pick from recent tasks")
    .action(async (idArg: string | undefined) => {
      const term = createTerminal({ time: true });
      if (!idArg && !term.interactive) {
        throw new UsageError("`af resume` needs a task id when there is no terminal to ask on.");
      }
      const client = await connect();
      if (!idArg) return chat(client, { kind: "pick" });
      const id = await resolveTaskId(client, idArg);
      if (term.interactive) return chat(client, { kind: "open", taskId: id });
      // Nothing to type into: behave like `af watch`.
      await withSigint((signal) => watchTask(client, id, term, { fromStart: false, signal }));
    });

  program
    .command("send")
    .description(
      "Send a message to a task and follow it: steers it while it works, or starts its next turn once it has stopped",
    )
    .argument("<id>", "task id or unique prefix")
    .argument("<text...>", "your message")
    .option("--no-watch", "send and return")
    .action(async (idArg: string, text: string[], opts: { watch: boolean }) => {
      const client = await connect();
      const id = await resolveTaskId(client, idArg);
      const message = text.join(" ");
      const lastSeq = (await listAllEvents(client, id)).at(-1)?.seq ?? 0;
      const before = await client.getTask(id);
      const task = await client.sendMessage(id, { text: message });
      console.log(
        before.status === "queued" || before.status === "running"
          ? `Sent. Task ${id.slice(0, 8)} is still working; the author reads your message at its next step.`
          : `Sent. Task ${id.slice(0, 8)} is now ${task.status}.`,
      );
      if (!opts.watch) return;
      const term = createTerminal({ time: true });
      await withSigint((signal) =>
        watchTask(client, id, term, { fromStart: true, signal, after: lastSeq }),
      );
    });

  program
    .command("list")
    .alias("ls")
    .description("List your tasks, newest first")
    .option("--status <list>", "comma-separated statuses, e.g. running,awaiting_input")
    .option("--limit <n>", "how many to show", parseInteger(1, 200), 20)
    .option("--all", "show as many as the API returns in one page (200)")
    .option("--json", "print JSON")
    .action(async (opts: { status?: string; limit: number; all?: boolean; json?: boolean }) => {
      const client = await connect();
      const { tasks } = await client.listTasks({
        status: opts.status,
        limit: opts.all ? 200 : opts.limit,
      });
      if (opts.json) return print(tasks);
      for (const line of renderTaskList(tasks, createTerminal({ time: false }).ctx))
        console.log(line);
    });

  program
    .command("status")
    .description("Show a task, including any pending question and its PR")
    .argument("<id>", "task id or unique prefix (6+ characters)")
    .option("--json", "print JSON")
    .action(async (idArg: string, opts: { json?: boolean }) => {
      const client = await connect();
      const id = await resolveTaskId(client, idArg);
      const task = await client.getTask(id);
      if (opts.json) return print(task);
      for (const line of renderTaskDetail(task, createTerminal({ time: false }).ctx, { replyHint }))
        console.log(line);
      if (isTerminalStatus(task.status)) console.log(followUpHint(id));
    });

  program
    .command("watch")
    .description("Replay recent history and stream live events; Ctrl-C detaches")
    .argument("<id>", "task id or unique prefix")
    .option("--from-start", "replay the whole history, not just the recent tail")
    .option("-v, --verbose", "show the end of each command's output")
    .action(async (idArg: string, opts: { fromStart?: boolean; verbose?: boolean }) => {
      const client = await connect();
      const id = await resolveTaskId(client, idArg);
      const term = createTerminal({ time: true, verbose: Boolean(opts.verbose) });
      await withSigint((signal) =>
        watchTask(client, id, term, { fromStart: Boolean(opts.fromStart), signal }),
      );
    });

  program
    .command("reply")
    .description("Answer the question a task is waiting on")
    .argument("<id>", "task id or unique prefix")
    .argument("[answer...]", "option number, option id, or free text")
    .option("--fix <ids>", "escalation: finding ids to fix (side with the reviewer)")
    .option("--accept <ids>", "escalation: finding ids to accept as is (side with the author)")
    .option("--fix-all", "escalation: fix every disputed finding")
    .option("--accept-all", "escalation: accept every disputed finding")
    .option("--abandon", "escalation: cancel the task, open no PR")
    .option("--note <text>", "extra instructions for the author")
    .action(
      async (
        idArg: string,
        answer: string[],
        opts: {
          fix?: string;
          accept?: string;
          fixAll?: boolean;
          acceptAll?: boolean;
          abandon?: boolean;
          note?: string;
        },
      ) => {
        const client = await connect();
        const id = await resolveTaskId(client, idArg);
        const task = await client.getTask(id);
        const pending = task.pendingInput;
        if (task.status !== "awaiting_input" || !pending) {
          throw new Error(
            `Task ${id.slice(0, 8)} is not waiting for input (status: ${task.status}).`,
          );
        }

        const term = createTerminal({ time: false });
        const given =
          answer.length > 0 ||
          opts.fix ||
          opts.accept ||
          opts.fixAll ||
          opts.acceptAll ||
          opts.abandon ||
          opts.note;
        let request;
        if (given) {
          const parsed = parseReply(pending, { ...opts, answer });
          if (!parsed.ok) throw new UsageError(parsed.error);
          request = parsed.request;
        } else {
          if (!term.interactive) {
            throw new UsageError(
              "No answer given and no terminal to ask on. See `af reply --help`.",
            );
          }
          for (const line of renderQuestion(pending, term.ctx, replyHint(pending, id)))
            term.out(line);
          request = await promptForReply(term, pending);
          if (!request) return;
        }
        const updated = await client.reply(id, request);
        console.log(
          `Answered. Task is now ${updated.status}; follow it with: af watch ${id.slice(0, 8)}`,
        );
      },
    );

  program
    .command("cancel")
    .description("Cancel one or more tasks")
    .argument("<id...>", "task ids or unique prefixes")
    .action(async (idArgs: string[]) => {
      const client = await connect();
      for (const idArg of idArgs) {
        const id = await resolveTaskId(client, idArg);
        const task = await client.cancel(id);
        console.log(`Task ${id.slice(0, 8)} is now ${task.status}.`);
      }
    });

  program
    .command("delete")
    .alias("rm")
    .description(
      "Delete tasks and their history. Pull requests and branches they opened are left alone",
    )
    .argument("[id...]", "task ids or unique prefixes")
    .option("--stopped", "every task that is completed, failed or cancelled")
    .option("--status <list>", "every task in these statuses, e.g. failed,awaiting_input")
    .option("--older-than <age>", "only tasks last updated longer ago than this, e.g. 12h or 7d")
    .option("-y, --yes", "delete what the options select without listing it first")
    .action(
      async (
        idArgs: string[],
        opts: { stopped?: boolean; status?: string; olderThan?: string; yes?: boolean },
      ) => {
        const client = await connect();
        const selecting = Boolean(opts.stopped || opts.status || opts.olderThan);
        if (idArgs.length === 0 && !selecting) {
          throw new UsageError(
            "Name the tasks to delete, or select them with --stopped, --status or --older-than.",
          );
        }
        if (idArgs.length > 0 && selecting) {
          throw new UsageError("Give task ids or selection options, not both.");
        }

        let targets: { id: string; status: string; title: string }[];
        if (selecting) {
          const statuses = [
            ...(opts.stopped ? ["completed", "failed", "cancelled"] : []),
            ...(opts.status ? opts.status.split(",").map((s) => s.trim()) : []),
          ];
          const cutoff = opts.olderThan ? Date.now() - parseAge(opts.olderThan) : null;
          const all = [];
          let before: string | undefined;
          for (;;) {
            const { tasks } = await client.listTasks({
              limit: 200,
              ...(statuses.length > 0 && { status: statuses.join(",") }),
              ...(before && { before }),
            });
            all.push(...tasks);
            if (tasks.length < 200) break;
            before = tasks.at(-1)!.createdAt;
          }
          targets = all.filter(
            (task) => cutoff === null || new Date(task.updatedAt).getTime() < cutoff,
          );
          if (targets.length === 0) return console.log("No tasks match.");
          if (!opts.yes) {
            for (const task of targets) {
              console.log(`${task.id.slice(0, 8)}  ${task.status.padEnd(14)}  ${task.title}`);
            }
            console.log(
              `\n${targets.length} task(s) would be deleted. Run again with --yes to delete them.`,
            );
            return;
          }
        } else {
          targets = [];
          for (const idArg of idArgs) {
            targets.push(await client.getTask(await resolveTaskId(client, idArg)));
          }
        }

        let failed = 0;
        for (const task of targets) {
          const short = task.id.slice(0, 8);
          try {
            await deleteStopped(client, task.id);
            console.log(`Deleted ${short}  ${task.title}`);
          } catch (error) {
            failed++;
            console.error(
              `Could not delete ${short}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        if (failed > 0) throw new Error(`${failed} task(s) were not deleted.`);
      },
    );

  return program;
}

/** One line to stderr and the right exit code; nothing else leaks. */
export function exitCodeFor(error: unknown): { code: number; message: string } {
  if (error instanceof UsageError) return { code: 2, message: error.message };
  if (error instanceof ApiError) {
    const hint = error.status === 401 ? " (run `af login`)" : "";
    if (error.code === "signin_disabled") {
      return {
        code: 1,
        message:
          "This Agent Factory has no browser sign-in. Ask its operator for a token and run `af login --token <token>`.",
      };
    }
    return { code: 1, message: `${error.message}${hint}` };
  }
  if (error instanceof ConfigError) return { code: 1, message: error.message };
  return { code: 1, message: error instanceof Error ? error.message : String(error) };
}
