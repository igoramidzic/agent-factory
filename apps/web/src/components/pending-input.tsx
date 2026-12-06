import type { InputRequestDto, ReplyRequest } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { LoaderIcon, MessageCircleQuestionIcon } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";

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
    <Card className="border-amber-500/60">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <MessageCircleQuestionIcon className="size-4 text-amber-600 dark:text-amber-400" />
          This task is waiting for your answer
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {disagreements.length === 0 && (
          <p className="text-sm whitespace-pre-wrap">{input.question}</p>
        )}

        {disagreements.length > 0 && (
          <>
            <p className="text-sm">{input.question.split("\n", 1)[0]}</p>
            <ul className="flex flex-col gap-3">
              {disagreements.map((d) => (
                <li key={d.findingId} className="rounded-lg border p-3">
                  <p className="text-sm font-medium">
                    <span className="mr-2 font-mono text-xs text-muted-foreground">
                      {d.findingId}
                    </span>
                    {d.title}
                    {d.location && (
                      <span className="ml-2 font-mono text-xs text-muted-foreground">
                        {d.location}
                      </span>
                    )}
                  </p>
                  <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
                    <div>
                      <dt className="text-xs font-medium text-muted-foreground">Reviewer</dt>
                      <dd className="whitespace-pre-wrap">{d.reviewerPosition}</dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium text-muted-foreground">Author</dt>
                      <dd className="whitespace-pre-wrap">{d.authorPosition}</dd>
                    </div>
                  </dl>
                  <div className="mt-3 flex gap-2">
                    {(["fix", "accept"] as const).map((decision) => (
                      <Button
                        key={decision}
                        size="sm"
                        variant={decisions[d.findingId] === decision ? "default" : "outline"}
                        aria-pressed={decisions[d.findingId] === decision}
                        onClick={() =>
                          setDecisions((current) => ({ ...current, [d.findingId]: decision }))
                        }
                      >
                        {decision === "fix"
                          ? "Fix it (reviewer is right)"
                          : "Accept as is (author is right)"}
                      </Button>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
            <Button
              className="self-start"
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
              Send these decisions
            </Button>
          </>
        )}

        {input.options.length > 0 && (
          <div className="flex flex-col gap-2">
            {disagreements.length > 0 && (
              <p className="text-xs text-muted-foreground">Or settle all of them at once:</p>
            )}
            {input.options.map((option) => (
              <Button
                key={option.id}
                variant="outline"
                className="h-auto justify-start py-2 text-left whitespace-normal"
                disabled={reply.isPending}
                onClick={() => reply.mutate({ choice: option.id })}
              >
                <span>
                  <span className="block font-medium">{option.label}</span>
                  {option.description && (
                    <span className="block text-xs font-normal text-muted-foreground">
                      {option.description}
                    </span>
                  )}
                </span>
              </Button>
            ))}
          </div>
        )}

        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim()) reply.mutate({ text: text.trim() });
          }}
        >
          <Textarea
            aria-label="Answer in your own words"
            rows={2}
            placeholder={
              input.kind === "escalation"
                ? "Or give the author instructions"
                : "Or answer in your own words"
            }
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <Button
            type="submit"
            variant="secondary"
            className="self-start"
            disabled={reply.isPending || !text.trim()}
          >
            {reply.isPending && <LoaderIcon className="animate-spin" />}
            Send answer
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
