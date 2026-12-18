import type { InputRequestDto, ReplyRequest } from "@af/core/api-contract";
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
import { reviewDecisionPrompt, type DecisionPrompt } from "@af/core/domain";
import { readDecisionPrompt } from "@/lib/activity";
import { ChatComposer, ComposerForm } from "@/components/chat-composer";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

interface Disagreement {
  findingId: string;
  prompt: DecisionPrompt;
  context: string | undefined;
}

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
    return [{ findingId: d["findingId"], prompt, context }];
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

export function PendingInput({ taskId, input }: { taskId: string; input: InputRequestDto }) {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const reply = useMutation({
    mutationFn: (answer: Omit<ReplyRequest, "inputId">) =>
      client.reply(taskId, { inputId: input.id, ...answer }),
    onSuccess: (task) => applyTaskChange(queryClient, { kind: "upsert", task }),
  });
  const busy = reply.isPending || reply.isSuccess;
  const issues = disagreementsOf(input);
  const [page, setPage] = useState(0);
  const [answers, setAnswers] = useState<Decision[]>([]);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const text = drafts[page] ?? "";
  const issue = issues[page];
  function choose(decision: Decision["decision"], note = "") {
    if (!issue || busy) return;

    const next = answers.slice();
    next[page] = { findingId: issue.findingId, decision, ...(note ? { note } : {}) };
    if (!note) setDrafts({ ...drafts, [page]: "" });
    setAnswers(next);
    if (page + 1 < issues.length) setPage(page + 1);
    else if (next.length === issues.length) reply.mutate({ decisions: next });
  }
  const last = page === issues.length - 1;
  const error = reply.error && (
    <p role="alert" className="mt-1.5 text-xs text-negative">
      {errorMessage(reply.error)}
    </p>
  );
  if (!issue)
    return (
      <>
        <ChatComposer
          label="Your answer"
          placeholder={input.options.length ? "Or write an answer…" : "Write your answer…"}
          maxLength={10000}
          busy={busy}
          value={text}
          onChange={(value) => setDrafts({ 0: value })}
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
        {error}
      </>
    );
  return (
    <>
      <ComposerForm
        onSend={() => {
          if (text.trim()) choose("fix", text.trim());
        }}
      >
        <div className="relative overflow-clip text-xs/relaxed">
          {issues.length > 1 && (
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
                {page + 1} of {issues.length}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Next question"
                disabled={
                  last || !answers[page] || busy || text.trim() !== (answers[page]?.note ?? "")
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
            {issues.map((item, index) => (
              <DecisionSlide
                key={item.findingId}
                issue={item}
                active={page === index}
                paginated={issues.length > 1}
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
      {error}
    </>
  );
}

function DecisionSlide({
  issue,
  active,
  paginated,
  busy,
  selected,
  text,
  onDraft,
  choose,
}: {
  issue: Disagreement;
  active: boolean;
  paginated: boolean;
  busy: boolean;
  selected: Decision | undefined;
  text: string;
  onDraft: (value: string) => void;
  choose: (decision: Decision["decision"]) => void;
}) {
  // Keep the order identical for clicks and shortcuts, regardless of what Yes does.
  const choices = /^yes\b/i.test(issue.prompt.accept)
    ? (["accept", "fix"] as const)
    : (["fix", "accept"] as const);
  const first = useRef<HTMLButtonElement>(null);
  const second = useRef<HTMLButtonElement>(null);
  const custom = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (active && !busy) first.current?.focus({ preventScroll: true });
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
      if (event.key === "1" || event.key === "2") {
        event.preventDefault();
        choose(choices[event.key === "1" ? 0 : 1]);
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });

  return (
    <section
      inert={!active}
      aria-label={issue.prompt.question}
      className="min-w-0 max-h-[75dvh] overflow-y-auto pt-3"
    >
      <h2
        className={
          paginated
            ? "pl-3 pr-32 text-sm leading-7 font-semibold"
            : "px-3 text-sm leading-7 font-semibold"
        }
      >
        {issue.prompt.question}
      </h2>
      {issue.context && (
        <p className="px-3 pt-0.5 pb-1 text-xs/relaxed text-muted-foreground">{issue.context}</p>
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
          if (event.key === "ArrowUp") {
            if (target === custom.current && !onFirstLine(custom.current)) return;
            event.preventDefault();
            const previous = target === custom.current ? second : first;
            previous.current?.focus();
          } else if (event.key === "ArrowDown" && target !== custom.current) {
            event.preventDefault();
            (target === first.current ? second : custom).current?.focus();
          } else if (event.key === "Enter" && (target === custom.current || event.repeat)) {
            event.preventDefault();
            if (!event.repeat && text.trim()) custom.current?.form?.requestSubmit();
          }
        }}
      >
        {choices.map((value, index) => {
          const label = issue.prompt[value];
          const checked = selected?.decision === value && !selected.note;
          return (
            <Button
              key={value}
              ref={index === 0 ? first : second}
              type="button"
              variant="ghost"
              className="h-auto min-h-9 justify-start gap-2.5 px-2 py-1.5 text-left text-[0.8125rem] whitespace-normal focus:bg-muted focus-visible:ring-inset"
              aria-keyshortcuts={active ? String(index + 1) : undefined}
              aria-pressed={checked}
              disabled={busy}
              onClick={() => choose(value)}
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
              placeholder="Do something else…"
              rows={1}
              maxLength={2000}
              className="max-h-[18dvh] min-h-9 min-w-0 flex-1 resize-none border-0 px-0 py-2 text-[0.8125rem] leading-5 placeholder:text-muted-foreground focus-visible:ring-0 md:text-[0.8125rem] dark:bg-transparent"
              value={text}
              readOnly={busy}
              onChange={(event) => onDraft(event.target.value)}
            />
          </label>
          {selected?.note && selected.note === text.trim() && (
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
