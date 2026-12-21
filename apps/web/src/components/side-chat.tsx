import type { SideChatHistory, SideQuestion, SideTurn, TaskDetailDto } from "@af/core/api-contract";
import { ApiError } from "@af/client/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, LoaderIcon, MessageCircleIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ComposerAction } from "@/components/chat-composer";
import { ComposerForm } from "@/components/composer-dock";
import { Markdown } from "@/components/markdown";
import { ModelPicker } from "@/components/model-picker";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/format";
import { chatChoice, modelName, type ModelChoice } from "@/lib/models";
import { inFront, whenInFront } from "@/lib/in-front";
import { useSession } from "@/lib/session";
import { pressingState, type ChatState } from "@/lib/sidebar";
import { setSideNews, useSideNews } from "@/lib/side-news";

export function SideRequest({
  text,
  onConfirm,
  onDecline,
  busy,
  blocked,
}: {
  text: string;
  onConfirm: () => void;
  onDecline: () => void;
  busy?: boolean;
  blocked?: string | undefined;
}) {
  return (
    <div
      role="group"
      aria-label="Confirm side chat request"
      className="grid grid-cols-1 gap-3 border border-input bg-card p-3 text-sm"
    >
      <p className="font-medium">Send this request to the main chat?</p>
      <p className="max-h-60 overflow-auto whitespace-pre-wrap wrap-anywhere">{text}</p>
      {blocked && <p className="text-xs text-muted-foreground">{blocked}</p>}
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onDecline}>
          Keep here
        </Button>
        <Button type="button" size="sm" disabled={busy || !!blocked} onClick={onConfirm}>
          {busy && <LoaderIcon className="animate-spin" />} Send to main chat
        </Button>
      </div>
    </div>
  );
}

const preview = (turn: SideTurn) => (turn.kind === "request" ? turn.text : turn.question);

// The task page owns this state so switching tabs or hiding the panel never
// discards a question in progress or gives it to the main composer.
// Each side chat has its own tab; `chatId` is the one shown.
export function useSideChat(
  taskId: string,
  task: TaskDetailDto | undefined,
  chatId: string | undefined,
  listed: boolean,
  forward: (chatId: string, turnId: string, text: string) => Promise<void>,
) {
  const { client, user } = useSession();
  const cache = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [choices, setChoices] = useState<Record<string, Partial<ModelChoice>>>({});
  const [review, setReview] = useState<Record<string, boolean>>({});
  const key = ["side-chats", user.id, taskId];
  const news = useSideNews(user.id, taskId);
  // A question that failed out of sight. Only this page still has it to send again.
  const [failed, setFailed] = useState<string>();
  // The side chat on screen when an answer comes, or none once the page is left.
  const onScreen = useRef<string>(undefined);
  useEffect(() => {
    onScreen.current = chatId;
    return () => {
      onScreen.current = undefined;
    };
  }, [chatId]);
  const beingRead = (id: string) => onScreen.current === id && inFront();
  const unread = !!chatId && (news.has(chatId) || failed === chatId);
  useEffect(() => {
    const id = chatId;
    if (!unread || !id) return;
    return whenInFront(() => {
      setSideNews(user.id, taskId, id);
      setFailed(undefined);
    });
  }, [unread, chatId, user.id, taskId]);
  const history = useQuery({
    queryKey: [...key, chatId],
    queryFn: () => client.sideChats(taskId, chatId),
    enabled: !!chatId,
    refetchOnWindowFocus: false,
    retry: false,
  });
  // Every side chat of the task, to title their tabs and reopen them from a new tab.
  const list = useQuery({
    queryKey: [...key, "list"],
    queryFn: () => client.sideChats(taskId),
    enabled: listed,
    refetchOnWindowFocus: false,
    retry: false,
    select: (data) => data.chats,
  });
  const chats = list.data ?? history.data?.chats ?? [];
  const turns = history.data?.turns ?? [];
  chatId ??= "";
  const models = history.data?.models;
  const latest = turns.at(-1);
  const model = latest?.model ?? task?.model ?? history.data?.mainModel;
  const effort = latest?.effort ?? task?.effort;
  const selection = models && chatChoice(models, { model, effort }, [], choices[chatId] ?? {});
  const refresh = () => cache.invalidateQueries({ queryKey: key });
  const onError = (error: Error) => {
    if (error instanceof ApiError && error.status === 409) void refresh();
  };
  const ask = useMutation({
    mutationFn: (input: SideQuestion) => client.askSideChat(taskId, input),
    onMutate: (input) => {
      setFailed((id) => (id === input.chatId ? undefined : id));
    },
    onSuccess: (turn, input) => {
      if (!beingRead(input.chatId))
        setSideNews(
          user.id,
          taskId,
          input.chatId,
          turn.kind === "request" ? "needs-you" : "new-result",
        );
      setDrafts((values) => ({ ...values, [input.chatId]: "" }));
      setChoices((values) => ({
        ...values,
        [input.chatId]: { pinned: !!values[input.chatId]?.pinned },
      }));
      // Use the persisted turn immediately, even when the panel is hidden.
      // A different tab may already have refreshed this same exchange.
      const title = { id: input.chatId, title: input.question.slice(0, 100) };
      cache.setQueryData<SideChatHistory>([...key, input.chatId], (data) =>
        !data || data.turns.length !== input.after
          ? data
          : {
              ...data,
              chats: [
                data.chats.find((c) => c.id === input.chatId) ?? title,
                ...data.chats.filter((c) => c.id !== input.chatId),
              ],
              turns: [...data.turns, turn],
            },
      );
      cache.setQueryData<SideChatHistory>([...key, "list"], (data) =>
        !data || data.chats.some((c) => c.id === input.chatId)
          ? data
          : { ...data, chats: [title, ...data.chats] },
      );
      // A new chat's clearer name is ready with its first answer.
      if (!input.after) void cache.invalidateQueries({ queryKey: [...key, "list"] });
    },
    onError: (error, input) => {
      if (!beingRead(input.chatId)) setFailed(input.chatId);
      onError(error);
    },
  });
  const send = useMutation({
    mutationFn: ({ chatId, turn }: { chatId: string; turn: SideTurn }) =>
      forward(chatId, turn.id, preview(turn)),
    onSuccess: (_, input) => {
      cache.setQueriesData<SideChatHistory>(
        { queryKey: key },
        (data) =>
          data && {
            ...data,
            turns: data.turns.map((turn) =>
              turn.id === input.turn.id ? { ...turn, sent: true } : turn,
            ),
          },
      );
    },
    onError,
  });
  const draft = drafts[chatId] ?? "";
  const busy = ask.isPending || send.isPending;
  const error =
    (ask.variables?.chatId === chatId && ask.error) ||
    (send.variables?.chatId === chatId && send.error);
  const asking = ask.isPending ? ask.variables.chatId : undefined;
  const stateOf = (id: string): ChatState | undefined =>
    id === asking ? "working" : id === failed ? "new-failure" : news.get(id);
  return {
    history,
    /** What a side chat's dot says, or nothing where there is nothing new. */
    state: stateOf,
    /** One dot for all of the task's side chats, or for only those without an open tab. */
    leadState: (tabs: readonly string[], untabbed = false) => {
      // A first question that failed is listed nowhere once its tab is closed.
      const reachable = failed && (tabs.includes(failed) || chats.some((c) => c.id === failed));
      return pressingState(
        [asking, reachable ? failed : undefined, ...news.keys()].flatMap((id) =>
          id && !(untabbed && tabs.includes(id)) ? (stateOf(id) ?? []) : [],
        ),
      );
    },
    chats,
    turns,
    chatId,
    /** A side chat's name, or its first question while that is being answered. */
    title: (id: string) =>
      chats.find((c) => c.id === id)?.title ??
      (ask.isPending && ask.variables.chatId === id && !ask.variables.after
        ? ask.variables.question.slice(0, 100)
        : undefined),
    draft,
    model,
    models,
    choice: selection?.choice,
    setModel: (choice: ModelChoice) => {
      ask.reset();
      setChoices((values) => ({ ...values, [chatId]: choice }));
    },
    busy,
    error,
    pending: ask.isPending && ask.variables.chatId === chatId ? ask.variables : undefined,
    change: (text: string) => setDrafts((values) => ({ ...values, [chatId]: text })),
    ask: () => {
      const question = draft.trim();
      if (!question || busy || !history.data) return;
      const last = ask.variables;
      const id =
        ask.isError &&
        last?.chatId === chatId &&
        last.question === question &&
        last.after === turns.length
          ? last.id
          : crypto.randomUUID();
      send.reset();
      ask.mutate({ chatId, question, id, after: turns.length, ...selection?.changes });
    },
    reviewing: (turn: SideTurn) =>
      review[turn.id] ?? (turn.kind === "request" && turn === turns.at(-1)),
    review: (turn: SideTurn, show: boolean) => {
      send.reset();
      setReview((values) => ({ ...values, [turn.id]: show }));
    },
    confirm: (turn: SideTurn) => {
      if (!busy) send.mutate({ chatId, turn });
    },
  };
}

export function SideChat({
  chat,
  historyOnly,
  blocked,
}: {
  chat: ReturnType<typeof useSideChat>;
  historyOnly?: boolean | undefined;
  blocked: string | undefined;
}) {
  const { history, chatId, turns, pending, busy } = chat;
  const scroll = useRef<HTMLDivElement>(null);
  const latest = turns.at(-1);
  const reviewing = latest && chat.reviewing(latest);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [chatId, turns.length, pending, reviewing, chat.error]);
  if (history.isError)
    return (
      <div className="grid justify-items-start gap-3 p-4">
        <p role="alert">{errorMessage(history.error)}</p>
        <Button variant="outline" onClick={() => void history.refetch()}>
          Retry
        </Button>
      </div>
    );
  if (!history.data)
    return (
      <p role="status" className="p-4 text-muted-foreground">
        Loading side chat…
      </p>
    );
  return (
    <div className="mx-auto flex h-full max-w-3xl flex-col gap-2 px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] wrap-anywhere">
      <div
        ref={scroll}
        role="log"
        aria-label="Side conversation"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain text-sm leading-relaxed"
      >
        {!turns.length && !pending && (
          <div className="mx-auto grid min-h-full max-w-72 content-center justify-items-center gap-2 text-center">
            <MessageCircleIcon className="mb-1 size-5 text-muted-foreground" />
            <h3 className="font-medium">Ask a question on the side</h3>
            <p className="text-muted-foreground">
              {historyOnly
                ? "Ask about this task without changing its history."
                : "Uses the main chat’s context. Only requests you confirm go back to the main chat."}
            </p>
          </div>
        )}
        {turns.map((turn) => (
          <div key={turn.id} className="grid grid-cols-1 gap-3 py-3">
            <p className="ml-auto w-fit max-w-[90%] border bg-card px-3 py-2 whitespace-pre-wrap">
              {turn.question}
            </p>
            {turn.kind === "answer" && <Markdown text={turn.text} />}
            {turn.sent ? (
              <div className="grid gap-1">
                {turn.kind === "request" && <p className="whitespace-pre-wrap">{turn.text}</p>}
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <CheckIcon className="size-3.5" />
                  Sent to main chat
                </span>
              </div>
            ) : historyOnly ? (
              turn.kind === "request" && <p className="whitespace-pre-wrap">{turn.text}</p>
            ) : chat.reviewing(turn) ? (
              <SideRequest
                text={preview(turn)}
                busy={busy}
                blocked={blocked}
                onDecline={() => chat.review(turn, false)}
                onConfirm={() => chat.confirm(turn)}
              />
            ) : (
              <button
                type="button"
                disabled={busy}
                className="w-fit text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                onClick={() => chat.review(turn, true)}
              >
                {turn.kind === "request" ? "Review request" : "Share question with main chat…"}
              </button>
            )}
          </div>
        ))}
        {pending && !turns.some((t) => t.id === pending.id) && (
          <div className="grid gap-3 py-3">
            <p className="ml-auto w-fit max-w-[90%] border bg-card px-3 py-2 whitespace-pre-wrap">
              {pending.question}
            </p>
            <span role="status" className="shimmer w-fit text-xs">
              Thinking
            </span>
          </div>
        )}
      </div>
      {chat.error && (
        <p role="alert" className="text-negative">
          {errorMessage(chat.error)}
        </p>
      )}
      <ComposerForm
        name="Side chat"
        label="Message side chat"
        focusKey={chatId}
        placeholder="Ask on the side…"
        value={pending ? "" : chat.draft}
        onChange={chat.change}
        onSend={chat.ask}
        readOnly={busy}
        footer={
          <>
            {chat.models && chat.choice ? (
              <ModelPicker
                inChat
                label="Side chat model"
                models={chat.models}
                value={chat.choice}
                onChange={chat.setModel}
                disabled={busy}
              />
            ) : (
              <span className="truncate px-1.5 text-xs text-muted-foreground">
                {chat.model ? modelName(chat.model) : "Main chat model"}
              </span>
            )}
            <ComposerAction
              label="Ask side chat"
              text={chat.draft.trim()}
              busy={!!pending}
              disabled={busy}
              resume={false}
              canSend={!busy && !!chat.draft.trim()}
            />
          </>
        }
      />
    </div>
  );
}
