import type { InputRequestDto, ReplyRequest } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleHelpIcon, LoaderIcon } from "lucide-react";
import { useState } from "react";
import { AgentLabel } from "@/components/agents";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { Markdown } from "@/components/markdown";

interface Disagreement {
  findingId: string;
  severity: string;
  title: string;
  location: string | null;
  reviewerPosition: string;
  authorPosition: string;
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
    return [
      {
        findingId: d["findingId"],
        severity: text("severity"),
        title: text("title"),
        location: typeof d["location"] === "string" ? d["location"] : null,
        reviewerPosition: text("reviewerPosition"),
        authorPosition: text("authorPosition"),
      },
    ];
  });
}

const DECISIONS = [
  { value: "fix", label: "Fix it" },
  { value: "accept", label: "Keep as is" },
] as const;

/** The question a task is blocked on, with every way the API accepts an answer. */
export function PendingInput({ taskId, input }: { taskId: string; input: InputRequestDto }) {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const [decisions, setDecisions] = useState<Record<string, "fix" | "accept">>({});
  const disagreements = disagreementsOf(input);

  const reply = useMutation({
    mutationFn: (answer: Omit<ReplyRequest, "inputId">) =>
      client.reply(taskId, { inputId: input.id, ...answer }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["tasks"] }),
  });
  const allDecided = disagreements.length > 0 && disagreements.every((d) => decisions[d.findingId]);

  return (
    <Card className="ring-warning/50">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CircleHelpIcon className="size-4 text-warning" />
          Needs your answer
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 text-xs/relaxed">
        <Markdown
          text={
            disagreements.length > 0 ? (input.question.split("\n", 1)[0] ?? "") : input.question
          }
        />

        {disagreements.length > 0 && (
          <>
            <ul className="grid gap-3">
              {disagreements.map((d) => (
                <li key={d.findingId} className="grid gap-3 border p-3">
                  <p className="font-medium" title={d.location ?? undefined}>
                    {d.title}
                  </p>
                  <dl className="m-0 grid gap-3 sm:grid-cols-2">
                    <div className="grid gap-1">
                      <dt className="text-muted-foreground">
                        <AgentLabel role="reviewer" />
                      </dt>
                      <dd className="m-0">
                        <Markdown text={d.reviewerPosition} />
                      </dd>
                    </div>
                    <div className="grid gap-1">
                      <dt className="text-muted-foreground">
                        <AgentLabel role="author" />
                      </dt>
                      <dd className="m-0">
                        <Markdown text={d.authorPosition} />
                      </dd>
                    </div>
                  </dl>
                  <div className="flex gap-2">
                    {DECISIONS.map(({ value, label }) => (
                      <Button
                        key={value}
                        size="sm"
                        variant={decisions[d.findingId] === value ? "default" : "outline"}
                        aria-pressed={decisions[d.findingId] === value}
                        onClick={() =>
                          setDecisions((current) => ({ ...current, [d.findingId]: value }))
                        }
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
            <Button
              className="justify-self-start"
              disabled={!allDecided || reply.isPending}
              onClick={() =>
                reply.mutate({
                  decisions: disagreements.map((d) => ({
                    findingId: d.findingId,
                    decision: decisions[d.findingId]!,
                  })),
                })
              }
            >
              Send decisions
            </Button>
          </>
        )}

        {input.options.length > 0 && (
          <div className="grid gap-2">
            {input.options.map((option) => (
              <Button
                key={option.id}
                variant="outline"
                className="h-auto justify-start py-2 text-left whitespace-normal"
                disabled={reply.isPending}
                onClick={() => reply.mutate({ choice: option.id })}
              >
                <span className="grid gap-0.5">
                  <span>{option.label}</span>
                  {option.description && (
                    <span className="line-clamp-2 font-normal text-muted-foreground">
                      {option.description}
                    </span>
                  )}
                </span>
              </Button>
            ))}
          </div>
        )}

        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim()) reply.mutate({ text: text.trim() });
          }}
        >
          <Textarea
            aria-label="Your answer"
            rows={1}
            className="min-h-8"
            placeholder={
              input.kind === "escalation"
                ? "Or give the coding agent instructions…"
                : "Or write an answer…"
            }
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <Button type="submit" variant="secondary" disabled={reply.isPending || !text.trim()}>
            {reply.isPending && <LoaderIcon className="animate-spin" />}
            Send
          </Button>
        </form>

        {reply.error && (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage(reply.error)}</AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}
