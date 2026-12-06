/**
 * The menu of slash commands that opens under the prompt when a line starts with
 * "/". Pure, so the terminal side (prompt.ts) only draws what this decides.
 */
import type { SlashCommand } from "./session";

/** The commands a partly typed line could be, or none once it is past the name. */
export function matchCommands(line: string, commands: SlashCommand[]): SlashCommand[] {
  if (!/^\/[A-Za-z]*$/.test(line)) return [];
  const typed = line.toLowerCase();
  return commands.filter((c) =>
    [c.name, ...(c.aliases ?? [])].some((name) => name.startsWith(typed)),
  );
}

/** What picking `command` puts on the line: commands that take arguments get a space. */
export function completion(command: SlashCommand): string {
  return command.args ? `${command.name} ` : command.name;
}

/** The menu's lines, each cut to `width` so none wraps. */
export function renderMenu(
  matches: SlashCommand[],
  selected: number,
  width: number,
  style: { dim: (s: string) => string; bold: (s: string) => string },
): string[] {
  const nameWidth = Math.max(...matches.map((c) => `${c.name} ${c.args ?? ""}`.length)) + 2;
  return matches.map((c, index) => {
    const head = `${index === selected ? "›" : " "} ${`${c.name} ${c.args ?? ""}`.padEnd(nameWidth)}`;
    const text = `${head}${c.description}`.slice(0, Math.max(width - 1, 0));
    const name = text.slice(0, head.length);
    const rest = text.slice(head.length);
    return index === selected ? style.bold(name) + rest : name + style.dim(rest);
  });
}
