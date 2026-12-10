import { PADDLE_STEP, type Side } from "./game";

export type Action =
  | { readonly type: "move"; readonly side: Side; readonly delta: number }
  | { readonly type: "pause" }
  | { readonly type: "restart" }
  | { readonly type: "quit" };

const ARROW_UP = ["\x1b[A", "\x1bOA"];
const ARROW_DOWN = ["\x1b[B", "\x1bOB"];

/**
 * Turns raw terminal input into game actions. One chunk can hold several key presses
 * when keys repeat quickly. With one player, both W/S and the arrow keys move the left paddle.
 */
export function parseKeys(data: string, twoPlayer: boolean): Action[] {
  const actions: Action[] = [];
  const arrowSide: Side = twoPlayer ? "right" : "left";
  let i = 0;
  while (i < data.length) {
    const rest = data.slice(i);
    const up = ARROW_UP.find((seq) => rest.startsWith(seq));
    const down = ARROW_DOWN.find((seq) => rest.startsWith(seq));
    if (up) {
      actions.push({ type: "move", side: arrowSide, delta: -PADDLE_STEP });
      i += up.length;
      continue;
    }
    if (down) {
      actions.push({ type: "move", side: arrowSide, delta: PADDLE_STEP });
      i += down.length;
      continue;
    }
    const key = data[i];
    i++;
    switch (key?.toLowerCase()) {
      case "w":
        actions.push({ type: "move", side: "left", delta: -PADDLE_STEP });
        break;
      case "s":
        actions.push({ type: "move", side: "left", delta: PADDLE_STEP });
        break;
      case " ":
      case "p":
        actions.push({ type: "pause" });
        break;
      case "r":
        actions.push({ type: "restart" });
        break;
      case "q":
      case "\x03": // Ctrl-C
        actions.push({ type: "quit" });
        break;
      default:
        break;
    }
  }
  return actions;
}
