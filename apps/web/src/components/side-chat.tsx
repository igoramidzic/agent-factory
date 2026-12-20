import type { SideChatHistory, SideQuestion, SideTurn, TaskDetailDto } from "@af/core/api-contract";
import { ApiError } from "@af/client/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  LoaderIcon,
  MessageCircleIcon,
  SquarePenIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ComposerForm } from "@/components/composer-dock";
import { Markdown } from "@/components/markdown";
import { ModelPicker } from "@/components/model-picker";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { errorMessage } from "@/lib/format";
import { chatChoice, modelName, type ModelChoice } from "@/lib/models";
import { useSession } from "@/lib/session";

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

// The task page owns this state so switching tools or hiding the panel never
// discards a question in progress or gives it to the main composer.
export function useSideChat(
  taskId: string,
  task: TaskDetailDto | undefined,
  open: boolean,
  forward: (chatId: string, turnId: string, text: string) => Promise<void>,
) {
  const { client, user } = useSession();
  const cache = useQueryClient();
  const [selected, select] = useState<string>();
  const [empty] = useState(() => crypto.randomUUID());
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [choices, setChoices] = useState<Record<string, Partial<ModelChoice>>>({});
  const [review, setReview] = useState<Record<string, boolean>>({});
  const key = ["side-chats", user.id, taskId];
  const history = useQuery({
    queryKey: [...key, selected],
    queryFn: () => client.sideChats(taskId, selected),
    enabled: open,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const chats = history.data?.chats ?? [];
  const turns = history.data?.turns ?? [];
  const chatId = selected ?? chats[0]?.id ?? empty;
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
    onSuccess: (turn, input) => {
      setDrafts((values) => ({ ...values, [input.chatId]: "" }));
      setChoices((values) => ({
        ...values,
        [input.chatId]: { pinned: !!values[input.chatId]?.pinned },
      }));
      // Use the persisted turn immediately, even when the panel is hidden.
      // A different tab may already have refreshed this same exchange.
      cache.setQueryData<SideChatHistory>([...key, selected], (data) => {
        if (!data || chatId !== input.chatId || data.turns.length !== input.after) return data;
        const current = data.chats.find((c) => c.id === chatId) ?? {
          id: chatId,
          title: input.question.slice(0, 100),
        };
        return {
          ...data,
          chats: [current, ...data.chats.filter((c) => c.id !== chatId)],
          turns: [...data.turns, turn],
        };
      });
    },
    onError,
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
  return {
    history,
    chats,
    turns,
    chatId,
    select,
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
  blocked,
}: {
  chat: ReturnType<typeof useSideChat>;
  blocked: string | undefined;
}) {
  const { history, chats, chatId, turns, pending, busy } = chat;
  const scroll = useRef<HTMLDivElement>(null);
  const latest = turns.at(-1);
  const reviewing = latest && chat.reviewing(latest);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [chatId, turns.length, pending, reviewing, chat.error]);
  const title = chats.find((c) => c.id === chatId)?.title ?? "New side chat";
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
    <div className="mx-auto flex h-full max-w-3xl flex-col gap-2 px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] wrap-anywhere">
      <div className="flex items-center justify-between gap-2 pt-3">
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="-ml-2 min-w-0 shrink"
              aria-label="Side chat history"
              disabled={!chats.length || busy}
            >
              <span className="truncate">{title}</span>
              <ChevronDownIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-64">
            {chats.map((c) => (
              <DropdownMenuItem key={c.id} onSelect={() => chat.select(c.id)}>
                <span className="truncate">{c.title}</span>
                {chatId === c.id && <CheckIcon />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground"
          aria-label="New side chat"
          title="New side chat"
          disabled={busy || !turns.length}
          onClick={() => chat.select(crypto.randomUUID())}
        >
          <SquarePenIcon />
        </Button>
      </div>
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
              Uses the main chat’s context. Only requests you confirm go back to the main chat.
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
            <div className="flex min-w-0 flex-1 items-center">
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
                <span className="truncate px-1 text-muted-foreground">
                  {chat.model ? modelName(chat.model) : "Main chat model"}
                </span>
              )}
            </div>
            <Button
              type="submit"
              size="icon"
              aria-label="Ask side chat"
              disabled={busy || !chat.draft.trim()}
            >
              {pending ? <LoaderIcon className="animate-spin" /> : <ArrowUpIcon />}
            </Button>
          </>
        }
      />
    </div>
  );
}
