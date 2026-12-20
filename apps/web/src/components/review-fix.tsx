import { ApiError } from "@af/client/browser";
import { useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import type { ReviewChat, ReviewFix, ReviewPin } from "@af/core/api-contract";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";

/** Keep a lost response retry bound to the exact task, pin and selected IDs. */
export function ReviewFixButton({
  pin,
  chat,
  selection,
  clear,
  refresh,
  onTraceUnavailable,
}: {
  pin: ReviewPin | null;
  chat: ReviewChat | null;
  selection: ReviewFix["selection"];
  clear: () => void;
  refresh: () => void;
  onTraceUnavailable?: (message: string) => void;
}) {
  const { client } = useSession();
  const navigate = useNavigate();
  const request = useRef<{ key: string; id: string } | null>(null);
  const start = useMutation({
    mutationFn: (input: ReviewFix) => client.fixReview(input),
    onSuccess: ({ taskId }) => navigate("/tasks/" + taskId),
    onError: (reason) => {
      if (!(reason instanceof ApiError)) return;
      if ([401, 403, 404, 409].includes(reason.status)) {
        clear();
        refresh();
      } else if (reason.status === 422 && onTraceUnavailable) {
        onTraceUnavailable(errorMessage(reason));
        refresh();
      }
    },
  });
  if (!chat?.published || !chat.fixes || !pin || pin.state !== "opened") return null;
  const body = { taskId: chat.taskId, pin, selection };
  const key = JSON.stringify(body);
  return (
    <div className="grid justify-items-start gap-1">
      <Button
        type="button"
        size="sm"
        disabled={
          chat.busy ||
          start.isPending ||
          (selection.kind === "discussions" && !selection.threads.length)
        }
        onClick={() => {
          if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
          start.mutate({ ...body, requestId: request.current.id });
        }}
      >
        {start.isPending ? "Opening chat…" : "Fix in chat"}
      </Button>
      <p className="text-xs text-muted-foreground">
        {chat.busy
          ? "Wait for the current turn to finish."
          : "Edit in the linked chat. Review the diff before publishing."}
      </p>
      {start.error && request.current?.key === key && (
        <p role="alert">{errorMessage(start.error)}</p>
      )}
    </div>
  );
}
