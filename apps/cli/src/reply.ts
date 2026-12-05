/**
 * Turns what the user typed into a ReplyRequest. Pure: the pending question is passed
 * in, so option numbers and finding ids can be validated before anything is sent.
 */
import {
  ESCALATION_OPTIONS,
  type EscalationDetails,
  type InputRequestDto,
  type ReplyRequest,
} from "@af/core";

export interface ReplyArgs {
  /** Positional words after the task id. */
  answer: readonly string[];
  /** Comma-separated finding ids (commander passes the raw string). */
  fix?: string | undefined;
  accept?: string | undefined;
  fixAll?: boolean | undefined;
  acceptAll?: boolean | undefined;
  abandon?: boolean | undefined;
  note?: string | undefined;
}

export type ParsedReply = { ok: true; request: ReplyRequest } | { ok: false; error: string };

const fail = (error: string): ParsedReply => ({ ok: false, error });

function splitIds(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function escalationDetails(input: InputRequestDto): EscalationDetails | null {
  const details = input.details as Partial<EscalationDetails> | null | undefined;
  if (input.kind !== "escalation" || !details || !Array.isArray(details.disagreements)) return null;
  return details as EscalationDetails;
}

/** Exact id (any case), else a unique `-F1` style suffix, so `F1` works for `R1-F1`. */
function matchFinding(ids: readonly string[], given: string): string | { error: string } {
  const lower = given.toLowerCase();
  const exact = ids.find((id) => id.toLowerCase() === lower);
  if (exact) return exact;
  const suffix = ids.filter((id) => id.toLowerCase().endsWith(`-${lower}`));
  const [only, second] = suffix;
  if (only && !second) return only;
  if (second) return { error: `"${given}" matches several findings: ${suffix.join(", ")}.` };
  return { error: `Unknown finding "${given}". Known: ${ids.join(", ") || "(none)"}.` };
}

export function parseReply(input: InputRequestDto, args: ReplyArgs): ParsedReply {
  const words = args.answer.join(" ").trim();
  const fixIds = splitIds(args.fix);
  const acceptIds = splitIds(args.accept);
  const hasDecisions = fixIds.length > 0 || acceptIds.length > 0;
  const shortcuts: string[] = [];
  if (args.fixAll) shortcuts.push(ESCALATION_OPTIONS.fixAll);
  if (args.acceptAll) shortcuts.push(ESCALATION_OPTIONS.acceptAll);
  if (args.abandon) shortcuts.push(ESCALATION_OPTIONS.abandon);
  const note = args.note?.trim() || undefined;

  const modes = [words !== "", hasDecisions, shortcuts.length > 0].filter(Boolean).length;
  if (modes > 1) {
    return fail(
      "Give one kind of answer: an option/text, per-finding --fix/--accept, or one of --fix-all, --accept-all, --abandon.",
    );
  }

  if (shortcuts.length > 1) return fail("Pick only one of --fix-all, --accept-all, --abandon.");
  const [shortcut] = shortcuts;
  if (shortcut) {
    if (!input.options.some((o) => o.id === shortcut)) {
      return fail(`This question has no "${shortcut}" option; it is not an escalation.`);
    }
    return {
      ok: true,
      request: { inputId: input.id, choice: shortcut, ...(note ? { text: note } : {}) },
    };
  }

  if (hasDecisions) {
    const details = escalationDetails(input);
    if (!details) return fail("--fix/--accept only apply to a review escalation.");
    const known = details.disagreements.map((d) => d.findingId);
    const decisions = new Map<string, "fix" | "accept">();
    for (const [list, decision] of [
      [fixIds, "fix"],
      [acceptIds, "accept"],
    ] as const) {
      for (const given of list) {
        const matched = matchFinding(known, given);
        if (typeof matched !== "string") return fail(matched.error);
        if (decisions.has(matched)) return fail(`Finding ${matched} is listed more than once.`);
        decisions.set(matched, decision);
      }
    }
    const missing = known.filter((id) => !decisions.has(id));
    if (missing.length > 0) {
      return fail(
        `Decide every disputed finding; missing: ${missing.join(", ")} (or use --fix-all / --accept-all).`,
      );
    }
    return {
      ok: true,
      request: {
        inputId: input.id,
        decisions: known.map((findingId) => ({
          findingId,
          decision: decisions.get(findingId) ?? "fix",
        })),
        ...(note ? { text: note } : {}),
      },
    };
  }

  if (words === "") {
    if (!note) return fail("No answer given.");
    return { ok: true, request: { inputId: input.id, text: note } };
  }

  const option = matchOption(input, words);
  if (option.kind === "invalid") return fail(option.error);
  if (option.kind === "choice") {
    return {
      ok: true,
      request: { inputId: input.id, choice: option.id, ...(note ? { text: note } : {}) },
    };
  }
  return {
    ok: true,
    request: { inputId: input.id, text: note ? `${words}\n\n${note}` : words },
  };
}

type OptionMatch =
  { kind: "choice"; id: string } | { kind: "text" } | { kind: "invalid"; error: string };

function matchOption(input: InputRequestDto, words: string): OptionMatch {
  if (/^\d+$/.test(words)) {
    const index = Number(words);
    const option = input.options[index - 1];
    if (option) return { kind: "choice", id: option.id };
    // A bare number with no matching option is a mistake, not free text.
    return {
      kind: "invalid",
      error:
        input.options.length > 0
          ? `Option ${index} does not exist; choose 1-${input.options.length}.`
          : `This question has no numbered options; give your answer as text.`,
    };
  }
  const byId = input.options.find((o) => o.id.toLowerCase() === words.toLowerCase());
  return byId ? { kind: "choice", id: byId.id } : { kind: "text" };
}

/**
 * The interactive prompt takes one line. Besides an option or text it accepts
 * `fix R1-F1,R1-F2 accept R1-F3` for escalations.
 */
export function lineToReplyArgs(line: string): ReplyArgs {
  const trimmed = line.trim();
  const decisionLine = /^(fix|accept)\b/i.test(trimmed);
  if (!decisionLine) return { answer: [trimmed] };
  const fix: string[] = [];
  const accept: string[] = [];
  let current: string[] = fix;
  for (const token of trimmed.split(/\s+/)) {
    const lower = token.toLowerCase();
    if (lower === "fix") current = fix;
    else if (lower === "accept") current = accept;
    else current.push(token);
  }
  return { answer: [], fix: fix.join(","), accept: accept.join(",") };
}

/** Splits a line into words, honouring single and double quotes and backslash escapes. */
export function tokenize(line: string): string[] | { error: string } {
  const tokens: string[] = [];
  let current = "";
  let started = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? "";
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < line.length) current += line[++i] ?? "";
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) tokens.push(current);
      current = "";
      started = false;
    } else {
      current += ch;
      started = true;
    }
  }
  if (quote) return { error: `Unclosed ${quote} in the answer.` };
  if (started) tokens.push(current);
  return tokens;
}

const VALUE_FLAGS = new Set(["--fix", "--accept", "--note"]);
const BOOLEAN_FLAGS = new Set(["--fix-all", "--accept-all", "--abandon"]);

/**
 * One typed line, parsed like the arguments of `af reply`. A line that starts with `--`
 * uses the flag syntax (`--fix R1-F1 --accept R2-F1 --note "..."`, `--fix-all`, ...);
 * anything else is an option number/id, free text, or the short `fix R1-F1 accept R1-F2` form.
 */
export function parseReplyLine(input: InputRequestDto, line: string): ParsedReply {
  const trimmed = line.trim();
  if (!trimmed.startsWith("--")) return parseReply(input, lineToReplyArgs(trimmed));

  const tokens = tokenize(trimmed);
  if (!Array.isArray(tokens)) return fail(tokens.error);
  const args: {
    answer: string[];
    fix?: string;
    accept?: string;
    fixAll?: boolean;
    acceptAll?: boolean;
    abandon?: boolean;
    note?: string;
  } = { answer: [] };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? "";
    if (!token.startsWith("--")) {
      args.answer.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const name = eq === -1 ? token : token.slice(0, eq);
    if (BOOLEAN_FLAGS.has(name)) {
      if (name === "--fix-all") args.fixAll = true;
      else if (name === "--accept-all") args.acceptAll = true;
      else args.abandon = true;
    } else if (VALUE_FLAGS.has(name)) {
      const value = eq === -1 ? tokens[++i] : token.slice(eq + 1);
      if (value === undefined || value === "") return fail(`${name} needs a value.`);
      if (name === "--fix") args.fix = args.fix ? `${args.fix},${value}` : value;
      else if (name === "--accept") args.accept = args.accept ? `${args.accept},${value}` : value;
      else args.note = value;
    } else {
      return fail(
        `Unknown option ${name}. Use --fix, --accept, --fix-all, --accept-all, --abandon, --note.`,
      );
    }
  }
  return parseReply(input, args);
}
