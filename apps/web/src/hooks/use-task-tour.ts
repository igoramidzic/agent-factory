import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useMatch, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { API_BASE_URL, useSession } from "@/lib/session";
import {
  PRACTICE_PATH,
  reached,
  readProgress,
  remember,
  STEPS,
  stepOn,
  tourKey,
  type SentFrom,
  type StepId,
  type TourProgress,
} from "@/lib/task-tour";
import { reducedMotion } from "@/lib/utils";

/** How long the practice work takes to fade out. */
const FINISH_MS = 500;

export function useTaskTour() {
  const { user, client } = useSession();
  const key = tourKey(API_BASE_URL, user.email);
  const [progress, setProgress] = useState<TourProgress>(() =>
    user.onboardingCompleted ? "done" : readProgress(key),
  );
  /** The practice repository list is open, and needs the room. */
  const [picking, setPicking] = useState(false);
  /** The practice request is being written. */
  const [typing, setTyping] = useState(false);
  /** It is being sent. */
  const [sending, setSending] = useState(false);
  const [sentFrom, setSentFrom] = useState<SentFrom | null>(null);
  /** A cursor is on its way to the Tasks tab, to show where the next step is. */
  const [leaving, setLeaving] = useState(false);
  /** The last card is closed, and the practice work is on its way out. */
  const [finishing, setFinishing] = useState(false);
  const [startedAt, setStartedAt] = useState(Date.now);
  const onList = useMatch("/tasks");
  const onPractice = useMatch(PRACTICE_PATH);
  const [params] = useSearchParams();
  const navigate = useNavigate();

  const { mutate: sync } = useMutation({
    mutationFn: () => client.completeOnboarding(),
    retry: 1,
    onError: () => toast.error("Couldn’t save tour completion to your account."),
  });
  const synced = useRef(false);
  useEffect(() => {
    if (progress !== "done" || synced.current) return;
    synced.current = true;
    remember(key, "done");
    // Also repairs a reset account on sign-in, without flashing the tour.
    if (user.onboardingCompleted === false) sync();
  }, [key, progress, sync, user.onboardingCompleted]);

  // Any other page, or a search, is the app as usual. The tour waits on the task list.
  const page = onPractice ? "task" : onList && !params.get("q") ? "list" : null;
  const step = (page && stepOn(progress, page)) ?? null;
  const index = step ? STEPS.indexOf(step) : -1;

  function goTo(next: TourProgress) {
    remember(key, next);
    setProgress(next);
    setPicking(false);
    setTyping(false);
    setFinishing(false);
    // The next page takes a moment to come up. Until then this one is still on its way out.
    setSending((was) => was && next === "asked");
    setLeaving((was) => was && next === "tasks");
    const target = STEPS.find((entry) => entry.id === next)?.page ?? "list";
    if (target !== page) void navigate(target === "task" ? PRACTICE_PATH : "/tasks");
  }

  const advance = () => goTo(STEPS[index + 1]?.id ?? "done");
  const last = index === STEPS.length - 1;
  const finish = useRef(advance);
  useEffect(() => {
    finish.current = advance;
  });
  useEffect(() => {
    if (!finishing) return;
    const timer = setTimeout(() => finish.current(), FINISH_MS);
    return () => clearTimeout(timer);
  }, [finishing]);
  return {
    step,
    index,
    total: STEPS.length,
    last,
    startedAt,
    picking,
    setPicking,
    typing,
    write: () => setTyping(true),
    sentFrom,
    sending: sending && page === "list",
    send: () => setSending(true),
    sent: (from: SentFrom) => {
      setSentFrom(from);
      advance();
    },
    /** Whether something is on screen yet: always, outside the tour. */
    shows: (id: StepId) => !step || reached(step.id, id),
    next: () => {
      if (step?.id === "result" && !reducedMotion()) setLeaving(true);
      else if (last && !reducedMotion()) setFinishing(true);
      else advance();
    },
    finishing,
    leaving: leaving && page === "task",
    /** The cursor has clicked. */
    arrive: advance,
    back: index > 0 ? () => goTo(STEPS[index - 1]!.id) : null,
    restart: () => {
      setStartedAt(Date.now());
      goTo("request");
    },
  };
}

export type TaskTour = ReturnType<typeof useTaskTour>;
