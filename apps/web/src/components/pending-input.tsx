import type { InputRequestDto, ReplyRequest, TaskDetailDto } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LoaderIcon,
  PencilIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { reviewDecisionPrompt } from "@af/core/domain";
import { readDecisionPrompt } from "@/lib/activity";
import { ChatComposer, ComposerForm } from "@/components/chat-composer";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

type Questions = NonNullable<TaskDetailDto["clarificationQuestions"]>;
type Question = Questions[number] & { context?: string | undefined };
type Answer = { option?: number; text: string };
type Disagreement = Question & { findingId: string; decisions: Decision["decision"][] };

/** The points an escalation asks about, when the question is one. Read defensively. */
function disagreementsOf(input: InputRequestDto): Disagreement[] {
  const details = input.details;
  if (input.kind !== "escalation" || typeof details !== "object" || details === null) return [];
  const list = (details as { disagreements?: unknown }).disagreements;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const d = entry as Record<string, unknown>;
    if (typeof d["findingId"] !== "string") return [];
    const text = (key: string) => (typeof d[key] === "string" ? d[key] : "");
    const prompt = reviewDecisionPrompt(
      readDecisionPrompt(d["decisionPrompt"]),
      text("title"),
      text("reviewerPosition"),
      text("authorPosition"),
      d["raisedBy"] === "verifier",
    );
    // Only use the short opening explanation. Later lines contain review notes or logs.
    const lead = text("reviewerPosition").split("\n", 1)[0]?.trim();
    const context =
      lead &&
      lead.length <= 220 &&
      d["raisedBy"] !== "verifier" &&
      ![prompt.question, prompt.accept, prompt.fix].some((line) => line.includes(lead)) &&
      !/\b(i|my|we|our)\b/i.test(lead)
        ? lead
        : undefined;
    const decisions: Decision["decision"][] = /^yes\b/i.test(prompt.accept)
      ? ["accept", "fix"]
      : ["fix", "accept"];
    return [
      {
        findingId: d["findingId"],
        question: prompt.question,
        context,
        decisions,
        options: decisions.map((key) => prompt[key]),
      },
    ];
  });
}

type Decision = NonNullable<ReplyRequest["decisions"]>[number];

// Mirror the textarea's wrapping so Up still moves the caret within a soft-wrapped paragraph.
function onFirstLine(field: HTMLTextAreaElement) {
  const { selectionStart: start, selectionEnd: end, value } = field;
  if (start !== end || value.slice(0, start).includes("\n")) return false;
  if (!start) return true;
  const style = getComputedStyle(field);
  const mirror = document.createElement("div");
  Object.assign(mirror.style, {
    position: "fixed",
    visibility: "hidden",
    top: "0",
    left: "0",
    width: field.clientWidth + "px",
    font: style.font,
    lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing,
    whiteSpace: style.whiteSpace,
    overflowWrap: style.overflowWrap,
    wordBreak: style.wordBreak,
    tabSize: style.tabSize,
  });
  const node = document.createTextNode(value);
  mirror.append(node);
  document.body.append(mirror);
  const range = document.createRange();
  range.setStart(node, start);
  range.collapse(true);
  const first =
    range.getBoundingClientRect().top - mirror.getBoundingClientRect().top <
    parseFloat(style.lineHeight);
  mirror.remove();
  return first;
}

export function PendingInput({
  taskId,
  input,
  cancelling = false,
  questions,
}: {
  taskId: string;
  input: InputRequestDto;
  cancelling?: boolean;
  questions?: Questions | undefined;
}) {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const reply = useMutation({
    mutationFn: (answer: Omit<ReplyRequest, "inputId">) =>
      client.reply(taskId, { inputId: input.id, ...answer }),
    onSuccess: (task) => applyTaskChange(queryClient, { kind: "upsert", task }),
  });
  const busy = cancelling || reply.isPending || reply.isSuccess;
  const issues = disagreementsOf(input);
  const [text, setText] = useState("");
  const error = reply.error && (
    <p role="alert" className="mt-1.5 text-xs text-negative">
      {errorMessage(reply.error)}
    </p>
  );
  return (
    <>
      {issues.length ? (
        <QuestionForm
          questions={issues}
          busy={busy}
          review
          onSubmit={(answers) => {
            const decisions = answers.map(({ option, text }, index): Decision => {
              const issue = issues[index]!;
              return option === undefined
                ? { findingId: issue.findingId, decision: "fix", note: text }
                : { findingId: issue.findingId, decision: issue.decisions[option]! };
            });
            reply.mutate({ decisions });
          }}
        />
      ) : input.kind === "clarification" && questions?.length ? (
        <QuestionForm
          questions={questions}
          busy={busy}
          onSubmit={(answers) => {
            const first = answers[0]!;
            const choice =
              answers.length === 1 && first.option !== undefined
                ? input.options[first.option]?.id
                : undefined;
            if (choice) reply.mutate({ choice });
            else
              reply.mutate({
                text:
                  answers.length === 1
                    ? first.text
                    : answers.map((a, i) => `${i + 1}. ${a.text}`).join("\n"),
              });
          }}
        />
      ) : (
        <ChatComposer
          label="Your answer"
          placeholder={input.options.length ? "Or write an answer…" : "Write your answer…"}
          maxLength={10000}
          busy={busy}
          value={text}
          onChange={setText}
          onSend={() => reply.mutate({ text: text.trim() })}
        >
          <div className="border-b text-xs/relaxed">
            <div className="grid max-h-[42dvh] grid-cols-1 gap-2 overflow-auto p-3">
              <Markdown text={input.question} />
              {input.kind !== "escalation" &&
                input.options.map((option) => (
                  <Button
                    type="button"
                    key={option.id}
                    variant="outline"
                    className="h-auto justify-start py-2 text-left whitespace-normal"
                    disabled={busy}
                    onClick={() => reply.mutate({ choice: option.id })}
                  >
                    <span className="grid min-w-0 gap-0.5 wrap-anywhere">
                      {option.label}
                      <span className="font-normal text-muted-foreground">
                        {option.description}
                      </span>
                    </span>
                  </Button>
                ))}
            </div>
          </div>
        </ChatComposer>
      )}
      {error}
    </>
  );
}

export function QuestionForm({
  questions,
  busy,
  review = false,
  onSubmit,
}: {
  questions: Question[];
  busy: boolean;
  review?: boolean;
  onSubmit: (answers: Answer[]) => void;
}) {
  const [page, setPage] = useState(0);
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const text = drafts[page] ?? "";
  const last = page === questions.length - 1;
  const selected = answers[page];
  function choose(option?: number) {
    if (busy) return;
    const value = option === undefined ? text.trim() : questions[page]?.options[option];
    if (!value) return;
    const next = answers.slice();
    next[page] = option === undefined ? { text: value } : { option, text: value };
    if (option !== undefined) setDrafts({ ...drafts, [page]: "" });
    setAnswers(next);
    if (last) onSubmit(next);
    else setPage(page + 1);
  }
  return (
    <ComposerForm onSend={() => choose()}>
      <div className="relative overflow-clip text-xs/relaxed">
        {questions.length > 1 && (
          <div className="absolute right-0 top-0 z-10 flex items-center gap-1 bg-card pb-1 pl-2 pr-3 pt-3 text-muted-foreground">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Previous question"
              disabled={!page || busy}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeftIcon />
            </Button>
            <span className="tabular-nums" aria-live="polite">
              {page + 1} of {questions.length}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Next question"
              disabled={
                last ||
                !selected ||
                busy ||
                text.trim() !== (selected.option === undefined ? selected.text : "")
              }
              onClick={() => setPage(page + 1)}
            >
              <ChevronRightIcon />
            </Button>
          </div>
        )}

        {/* A single moving track keeps all rows in sync. The tallest slide sets
              the height so the paginator stays still when answers wrap. */}
        <div
          className="grid grid-flow-col auto-cols-[100%] motion-safe:transition-transform motion-safe:duration-200"
          style={{ transform: `translateX(-${page * 100}%)` }}
        >
          {questions.map((item, index) => (
            <QuestionSlide
              key={index}
              question={item}
              review={review}
              active={page === index}
              paginated={questions.length > 1}
              busy={busy}
              selected={answers[index]}
              text={drafts[index] ?? ""}
              onDraft={(value) => setDrafts((current) => ({ ...current, [index]: value }))}
              choose={choose}
            />
          ))}
        </div>
      </div>
    </ComposerForm>
  );
}

function QuestionSlide({
  question,
  review,
  active,
  paginated,
  busy,
  selected,
  text,
  onDraft,
  choose,
}: {
  question: Question;
  review: boolean;
  active: boolean;
  paginated: boolean;
  busy: boolean;
  selected: Answer | undefined;
  text: string;
  onDraft: (value: string) => void;
  choose: (option: number) => void;
}) {
  const choices = question.options;
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const custom = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (active && !busy) (buttons.current[0] ?? custom.current)?.focus({ preventScroll: true });
  }, [active, busy]);
  useEffect(() => {
    if (!active || busy) return;
    function shortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      if (
        event.target !== custom.current &&
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          event.target.closest("input,textarea,select,[role=textbox]"))
      )
        return;
      // Once a custom answer is underway, digits belong to the text.
      if (event.target === custom.current && text.length > 0) return;
      if (document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]')) return;
      const index = Number(event.key) - 1;
      if (/^[1-9]$/.test(event.key) && index < choices.length) {
        event.preventDefault();
        choose(index);
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });

  return (
    <section
      inert={!active}
      aria-label={question.question}
      className="min-w-0 max-h-[75dvh] overflow-y-auto wrap-anywhere pt-3"
    >
      <h2
        className={
          paginated
            ? "pl-3 pr-32 text-sm leading-7 font-semibold"
            : "px-3 text-sm leading-7 font-semibold"
        }
      >
        {question.question}
      </h2>
      {question.context && (
        <p className="px-3 pt-0.5 pb-1 text-xs/relaxed text-muted-foreground">{question.context}</p>
      )}
      <div
        role="group"
        aria-label="Choose an answer"
        className="grid grid-cols-1 gap-0.5 p-2 pt-1"
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.shiftKey ||
            event.ctrlKey ||
            event.altKey ||
            event.metaKey
          )
            return;
          const target = event.target;
          const index =
            target === custom.current
              ? choices.length
              : buttons.current.findIndex((button) => button === target);
          if (event.key === "ArrowUp") {
            if (target === custom.current && !onFirstLine(custom.current)) return;
            event.preventDefault();
            buttons.current[index - 1]?.focus();
          } else if (event.key === "ArrowDown" && target !== custom.current) {
            event.preventDefault();
            (buttons.current[index + 1] ?? custom.current)?.focus();
          } else if (event.key === "Enter" && (target === custom.current || event.repeat)) {
            event.preventDefault();
            if (!event.repeat && text.trim()) custom.current?.form?.requestSubmit();
          }
        }}
      >
        {choices.map((label, index) => {
          const checked = selected?.option === index;
          return (
            <Button
              key={index}
              ref={(button) => {
                buttons.current[index] = button;
              }}
              type="button"
              variant="ghost"
              className="h-auto min-h-9 justify-start gap-2.5 px-2 py-1.5 text-left text-[0.8125rem] whitespace-normal focus:bg-muted focus-visible:ring-inset"
              aria-keyshortcuts={active && index < 9 ? String(index + 1) : undefined}
              aria-pressed={checked}
              disabled={busy}
              onClick={() => choose(index)}
            >
              <kbd className="grid size-5 shrink-0 place-items-center border bg-card font-mono text-xs text-muted-foreground">
                {index + 1}
              </kbd>
              {label}
              {checked && <CheckIcon className="ml-auto" />}
            </Button>
          );
        })}
        <div className="flex min-h-9 items-center gap-2.5 px-2 hover:bg-muted focus-within:bg-muted focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/50">
          <label className="flex min-w-0 flex-1 cursor-text items-center gap-2.5">
            <PencilIcon aria-hidden className="mx-0.5 size-4 shrink-0 text-muted-foreground" />
            <Textarea
              ref={custom}
              aria-label="Your answer"
              placeholder={
                review
                  ? "Do something else…"
                  : choices.length
                    ? "Or write an answer…"
                    : "Write your answer…"
              }
              rows={1}
              maxLength={review ? 2000 : 10000}
              className="max-h-[18dvh] min-h-9 min-w-0 flex-1 resize-none border-0 px-0 py-2 text-[0.8125rem] leading-5 placeholder:text-muted-foreground focus-visible:ring-0 md:text-[0.8125rem] dark:bg-transparent"
              value={text}
              readOnly={busy}
              onChange={(event) => onDraft(event.target.value)}
            />
          </label>
          {selected && selected.option === undefined && selected.text === text.trim() && (
            <CheckIcon className="size-4 shrink-0" aria-label="Selected" />
          )}
          <Button
            type="submit"
            size="icon-xs"
            disabled={!active || busy || !text.trim()}
            aria-label="Send instructions"
            title="Send instructions"
          >
            {busy ? <LoaderIcon className="animate-spin" /> : <ArrowUpIcon />}
          </Button>
        </div>
      </div>
    </section>
  );
}
