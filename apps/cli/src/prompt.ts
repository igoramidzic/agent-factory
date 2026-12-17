/**
 * A prompt that stays open while output arrives: each printed line is written
 * above the prompt, and the prompt is redrawn with whatever the user had typed.
 *
 * Typing "/" opens a menu of the slash commands under the prompt, narrowed as the
 * name is typed: Up/Down pick one, Tab completes it, Enter runs it, Esc hides it.
 * To take those keys before readline does, the keyboard reaches readline through
 * a filter stream rather than directly.
 */
import { PassThrough } from "node:stream";
import { createInterface, cursorTo, emitKeypressEvents, type Key } from "node:readline";
import type { Style } from "@af/client";
import { completion, matchCommands, renderMenu } from "./command-menu";
import { COMMANDS, PROMPT, type SessionIo } from "./session";

/** How long a first Ctrl-C at an empty prompt waits for a second one. */
const LEAVE_WINDOW_MS = 2_000;

export function createPromptIo(style: Style): SessionIo {
  const output = process.stdout;
  const stdin = process.stdin;

  // readline reads from `keys`, and sets raw mode on the real terminal through it.
  const keys = Object.assign(new PassThrough(), {
    isTTY: true,
    get isRaw() {
      return stdin.isRaw;
    },
    setRawMode(mode: boolean) {
      stdin.setRawMode(mode);
      return keys;
    },
  });
  const rl = createInterface({
    input: keys,
    output,
    terminal: true,
    historySize: 200,
    prompt: PROMPT,
  });
  let open = true;
  let leaving = false;

  // --- The command menu ----------------------------------------------------
  /** Whether the menu may show: it opens on typing, not on recalling history. */
  let menuActive = false;
  let menuShown = false;
  let selected = 0;
  const matches = () => (menuActive ? matchCommands(rl.line, COMMANDS) : []);

  /** Rewrites the prompt line, which also clears everything under it. */
  const hideMenu = () => {
    if (!menuShown) return;
    menuShown = false;
    rl.prompt(true);
  };

  const drawMenu = () => {
    if (!open) return;
    const found = matches();
    hideMenu();
    if (found.length === 0) return;
    selected = Math.min(selected, found.length - 1);
    const lines = renderMenu(found, selected, output.columns || 80, style);
    // Relative moves, so the way back up survives the terminal scrolling.
    output.write(`\n${lines.join("\n")}\x1b[${lines.length}A`);
    cursorTo(output, rl.getCursorPos().cols);
    menuShown = true;
  };

  /** Replaces what was typed, as if the user had typed `text` instead. */
  const setLine = (text: string) => {
    keys.write(`\x05\x15${text}`); // Ctrl-E, Ctrl-U: to the end, then delete it all
  };

  const onKey = (str: string | undefined, key: Key | undefined) => {
    if (!open) return;
    const name = key?.name;
    const found = matches();
    if (found.length > 0 && !key?.ctrl && !key?.meta) {
      const choice = found[selected]!;
      switch (name) {
        case "up":
        case "down":
          selected = (selected + (name === "up" ? -1 : 1) + found.length) % found.length;
          drawMenu();
          return;
        case "tab":
          setLine(completion(choice));
          setImmediate(drawMenu);
          return;
        case "escape":
          menuActive = false;
          hideMenu();
          return;
        case "return": {
          const typed = rl.line.toLowerCase();
          const exact = [choice.name, ...(choice.aliases ?? [])].includes(typed);
          menuActive = false;
          hideMenu();
          if (choice.args && !exact) {
            // It needs (or may take) more: complete it and let them go on typing.
            setLine(completion(choice));
            return;
          }
          if (!exact) setLine(choice.name);
          keys.write("\r");
          return;
        }
      }
    }

    if (name === "return" || name === "enter") {
      menuActive = false;
      hideMenu();
    } else if (name === "up" || name === "down") {
      menuActive = false; // history: leave the menu closed
    } else if (str && !key?.ctrl && !key?.meta) {
      menuActive = true;
      selected = 0;
    } else if (name === "backspace" || name === "delete") {
      menuActive = true;
    }
    keys.write(key?.sequence ?? str ?? "");
    setImmediate(drawMenu);
  };

  emitKeypressEvents(stdin);
  stdin.on("keypress", onKey);
  stdin.resume();

  rl.on("close", () => {
    open = false;
    stdin.off("keypress", onKey);
    stdin.pause();
  });

  const write = (text: string) => {
    if (!open) {
      output.write(`${text}\n`);
      return;
    }
    const hadMenu = menuShown;
    hideMenu();
    cursorTo(output, 0);
    output.write(`\x1b[2K${text}\n`);
    rl.prompt(true);
    if (hadMenu) drawMenu();
  };

  // Ctrl-C clears what was typed; at an empty prompt, twice in a row leaves.
  // Tasks run on the server, so leaving never stops one.
  rl.on("SIGINT", () => {
    if (rl.line.length > 0) {
      // Ctrl-U alone would leave any text to the right of the cursor.
      rl.write(null, { ctrl: true, name: "e" });
      rl.write(null, { ctrl: true, name: "u" });
      return;
    }
    if (leaving) {
      output.write("\n");
      rl.close();
      return;
    }
    leaving = true;
    write(style.dim("Press Ctrl-C again (or Ctrl-D) to leave. Tasks keep running on the server."));
    setTimeout(() => {
      leaving = false;
    }, LEAVE_WINDOW_MS).unref();
  });

  return {
    write,
    prompt(text) {
      if (!open) return;
      rl.setPrompt(text);
      rl.prompt();
    },
    lines: rl,
    close() {
      if (open) rl.close();
    },
  };
}
