/**
 * What only the history of a task from before chats has. Such a task ran in steps, where a
 * second agent reviewed the work, could ask the requester, and opened its request by itself.
 */
import type { EventDto } from "@af/core/api-contract";
import { isRecord, num, records, str, type Payload } from "@/lib/payload";
import type { Base, TimelineItem } from "@/lib/timeline";

export interface CheckResult {
  command: string;
  passed: boolean;
  failedOnBase: boolean;
  durationMs: number | undefined;
  output: string | undefined;
}

export interface ReviewRound {
  round: number | undefined;
  verdict: string | undefined;
  advisory: boolean;
  summary: string | undefined;
  findings: {
    id: string | undefined;
    severity: string;
    title: string;
    where: string | undefined;
  }[];
}

interface AnsweredQuestion {
  question: string;
  answer: string;
  note?: string;
}

export type OlderItem = Base &
  (
    | { kind: "step"; step: string; detail: string | undefined }
    | { kind: "checks"; checks: CheckResult[] }
    | { kind: "review"; review: ReviewRound }
    | { kind: "question"; question: string }
    | {
        kind: "answer";
        requestedAt?: string;
        text: string | undefined;
        responses?: AnsweredQuestion[];
      }
    | { kind: "pr"; updated: boolean; url: string | undefined; number: number | undefined }
    | { kind: "branch"; updated: boolean; branch: string; url: string | undefined }
  );

export function olderEvents(items: TimelineItem[]) {
  // What the findings of its reviews were called, and how the choices about them were put.
  const titles = new Map<string, string>();
  const prompts = new Map<string, DecisionPrompt>();
  let asked: { id: string; payload: Payload; index: number } | undefined;
  let submission: number | undefined;
  return {
    add(event: EventDto) {
      const { type, payload: p } = event;
      const base = { seq: event.seq, at: event.createdAt };
      switch (type) {
        case "step.started":
          items.push({
            ...base,
            kind: "step",
            step: str(p, "step", "name") ?? "step",
            detail: stepDetail(p),
          });
          break;
        case "step.finished": {
          const text = str(p, "summary");
          if (p.step !== "implement" || !text) break;
          // Some agents submit without any progress messages. Show their work during review.
          submission = items.length;
          items.push({ ...base, kind: "message", role: "author", text, submitted: true });
          break;
        }
        case "verify.result": {
          const last = items.at(-1);
          if (last?.kind === "checks") last.checks.push(checkResult(p));
          else items.push({ ...base, kind: "checks", checks: [checkResult(p)] });
          break;
        }
        case "review.round": {
          const review = reviewRound(p);
          for (const { id, title } of review.findings) if (id) titles.set(id, title);
          for (const entry of records(p.decisionPrompts)) {
            const id = str(entry, "findingId");
            const prompt = decisionPrompt(entry);
            if (id && prompt) prompts.set(id, prompt);
          }
          items.push({ ...base, kind: "review", review });
          break;
        }
        case "draft.confirmed": {
          const text = str(p, "text");
          if (text) items.push({ ...base, kind: "user", text, steer: false, automatic: false });
          break;
        }
        case "input.requested": {
          const id = str(p, "inputId");
          const question = str(p, "question") ?? "Waiting for input";
          asked = id ? { id, payload: p, index: items.length } : undefined;
          items.push({ ...base, kind: "question", question });
          break;
        }
        case "input.answered": {
          const request = asked?.id === str(p, "inputId") ? asked : undefined;
          const answer = isRecord(p.answer) ? p.answer : p;
          const responses = answeredQuestions(answer, request?.payload, titles, prompts);
          // The question is a part of its answer, unless nothing in the answer refers to it.
          const question =
            responses.length && request ? items.splice(request.index, 1)[0] : undefined;
          if (request) asked = undefined;
          items.push({
            ...base,
            kind: "answer",
            ...(question && { requestedAt: question.at }),
            text:
              responses.length && !Array.isArray(answer.decisions)
                ? undefined
                : str(answer, "text", "choice", "answer"),
            ...(responses.length && { responses }),
          });
          break;
        }
        case "pr.opened":
        case "pr.updated":
          items.push({
            ...base,
            kind: "pr",
            updated: type === "pr.updated",
            url: str(p, "url"),
            number: num(p, "number"),
          });
          break;
        case "branch.pushed":
          items.push({
            ...base,
            kind: "branch",
            updated: p.updated === true,
            branch: str(p, "branch") ?? "branch",
            url: str(p, "url"),
          });
          break;
      }
    },
    completed({ seq, createdAt, payload: p }: EventDto) {
      const summary = str(p, "summary", "message", "reason");
      // Move the last submission to the final reply when the pipeline repeats it.
      const last = submission === undefined ? undefined : items[submission];
      if (last?.kind === "message" && last.text === summary) items.splice(submission!, 1);
      submission = undefined;
      // A no-changes reason often repeats the reply. A patch reason can explain why it wasn't
      // published.
      const reason = isRecord(p.result) ? str(p.result, "reason") : undefined;
      items.push({
        seq,
        at: createdAt,
        kind: "outcome",
        outcome: "completed",
        text:
          summary && reason && summary.trim() !== reason.trim()
            ? `${summary}\n\n${reason}`
            : (summary ?? reason),
      });
    },
    /** A task that asked something ended with that first. Cancelled then, it has one end. */
    cancelled() {
      const last = items.at(-1);
      if (last?.kind !== "outcome" || last.outcome !== "completed") return;
      const { seq, at, text = "" } = last;
      items[items.length - 1] = { kind: "message", role: "author", seq, at, text };
    },
  };
}

function stepDetail(p: Payload): string | undefined {
  const round = num(p, "round");
  const maxRounds = num(p, "maxRounds");
  const pass = num(p, "pass");
  const parts = [
    round !== undefined && `round ${round}` + (maxRounds === undefined ? "" : ` of ${maxRounds}`),
    p.advisory === true && "advisory",
    pass !== undefined && pass > 1 && `pass ${pass}`,
    str(p, "repo"),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : undefined;
}

const checkResult = (p: Payload): CheckResult => ({
  command: str(p, "command") ?? "check",
  passed: p.passed === true,
  failedOnBase: p.failedOnBase === true,
  durationMs: num(p, "durationMs"),
  output: str(p, "output"),
});

const reviewRound = (p: Payload): ReviewRound => ({
  round: num(p, "round"),
  verdict: str(p, "verdict"),
  advisory: p.advisory === true,
  summary: str(p, "summary"),
  findings: records(p.findings).map((finding) => {
    const file = str(finding, "file");
    const line = num(finding, "line");
    return {
      id: str(finding, "id", "findingId"),
      severity: str(finding, "severity") ?? "?",
      title: str(finding, "title") ?? "(untitled)",
      where: file && (line === undefined ? file : `${file}:${line}`),
    };
  }),
});

/** A choice between two reviews of the same point, as it was put to the requester. */
interface DecisionPrompt {
  question: string;
  accept: string;
  fix: string;
}

function decisionPrompt(entry: Payload): DecisionPrompt | undefined {
  const question = str(entry, "question");
  const accept = str(entry, "accept");
  const fix = str(entry, "fix");
  return question && accept && fix ? { question, accept, fix } : undefined;
}

// Multi-question clarifications are saved as Markdown prompts and a numbered
// reply. Older clients also allow a single free-form answer to the whole set.
function clarificationResponses(prompt: string, text: string): AnsweredQuestion[] | undefined {
  const blocks = prompt.split(/\n\n(?=\*\*)/);
  if (blocks.length < 2) return;
  const questions: string[] = [];
  for (const block of blocks) {
    const heading = block.split("\n\n- ", 1)[0]!;
    if (!heading.startsWith("**") || !heading.endsWith("**")) return;
    questions.push(heading.slice(2, -2));
  }
  const answers = text.split(/\n(?=\d+\. )/);
  if (
    answers.length !== questions.length ||
    !answers.every((line, i) => line.startsWith(`${i + 1}. `))
  ) {
    return [{ question: questions.join("\n\n"), answer: text }];
  }
  return questions.map((question, i) => ({
    question,
    answer: answers[i]!.replace(/^\d+\. /, ""),
  }));
}

function answeredQuestions(
  answer: Payload,
  request: Payload | undefined,
  titles: ReadonlyMap<string, string>,
  prompts: ReadonlyMap<string, DecisionPrompt>,
): AnsweredQuestion[] {
  const question = request && str(request, "question");
  if (Array.isArray(answer.decisions)) {
    // Check failures may only appear in the saved escalation, not in a review round.
    const lines = question?.split("\n") ?? [];
    return records(answer.decisions).flatMap((entry) => {
      const id = str(entry, "findingId");
      const decision = str(entry, "decision");
      if (!id || (decision !== "fix" && decision !== "accept")) return [];
      const line = lines.find((line) => line.startsWith(id + " ["));
      const title = titles.get(id) ?? line?.replace(/^\S+ \[[^\]]+\] /, "") ?? id;
      const note = str(entry, "note");
      const prompt = prompts.get(id);
      return [
        {
          question: prompt?.question ?? title,
          // The custom input submits its instructions as the note on a fix decision.
          answer:
            decision === "accept"
              ? (prompt?.accept ?? "Keep as is")
              : (note ?? prompt?.fix ?? "Fix it"),
          ...(decision === "accept" && note && { note }),
        },
      ];
    });
  }
  const choice = str(answer, "choice");
  const option = records(request?.options).find((one) => one.id === choice);
  const label = (option && str(option, "label")) ?? choice;
  const text = str(answer, "text", "answer");
  if (request?.kind === "clarification" && question && text && !label) {
    const responses = clarificationResponses(question, text);
    if (responses) return responses;
  }
  const value = label ?? text;
  return question && value
    ? [{ question, answer: value, ...(label && text && { note: text }) }]
    : [];
}
