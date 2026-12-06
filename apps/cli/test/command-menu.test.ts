import { plainStyle } from "@af/client";
import { describe, expect, it } from "vitest";
import { completion, matchCommands, renderMenu } from "../src/command-menu";
import { COMMANDS } from "../src/session";

const names = (line: string) => matchCommands(line, COMMANDS).map((c) => c.name);

describe("the slash-command menu", () => {
  it("lists every command for a bare slash", () => {
    expect(names("/")).toEqual(COMMANDS.map((c) => c.name));
  });

  it("narrows as the name is typed, aliases included", () => {
    expect(names("/st")).toEqual(["/status"]);
    expect(names("/OP")).toEqual(["/open"]);
    expect(names("/q")).toEqual(["/exit"]);
    expect(names("/l")).toEqual(["/tasks"]);
  });

  it("closes once the line is past the name, or is not a command", () => {
    expect(names("/open 2")).toEqual([]);
    expect(names("/zzz")).toEqual([]);
    expect(names("fix /tmp")).toEqual([]);
    expect(names("")).toEqual([]);
  });

  it("completes commands that take arguments with a space", () => {
    const find = (name: string) => COMMANDS.find((c) => c.name === name)!;
    expect(completion(find("/open"))).toBe("/open ");
    expect(completion(find("/status"))).toBe("/status");
  });

  it("marks the selection and keeps lines within the width", () => {
    const lines = renderMenu(matchCommands("/", COMMANDS), 1, 30, plainStyle);
    expect(lines[0]!.startsWith("  /new")).toBe(true);
    expect(lines[1]!.startsWith("› /tasks")).toBe(true);
    expect(lines.every((l) => l.length <= 29)).toBe(true);
  });
});
