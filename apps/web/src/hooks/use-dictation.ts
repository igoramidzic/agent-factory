import type { Dictation, DictationCut } from "@af/client/browser";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { promptLimit, selectionEnd, type ComposerField } from "@/components/composer-input";
import { dictationFiles, type FileScope } from "@/hooks/use-file-suggestions";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import {
  microphoneProblem,
  openMicrophone,
  playTone,
  TONE_MS,
  type Microphone,
} from "@/lib/microphone";
import { track } from "@/lib/analytics";
import { useSession } from "@/lib/session";

/** `finishing`: the microphone is off and the last words are still on their way. */
export type DictationState = "idle" | "starting" | "recording" | "finishing";

const CUT: Record<DictationCut, string> = {
  limit: "Dictation stopped after nine minutes. Start again to go on.",
  late: "Your last words took too long to arrive. Check the end of your message.",
};

interface Take {
  audio: AudioContext;
  microphone?: Microphone;
  line?: Dictation;
  /** The message around the dictated words. */
  before: string;
  after: string;
  /** What this take last put in the box. Anything else there is someone's edit. */
  wrote: string[];
  recording: boolean;
  /** The message goes out as soon as the last words are in it. */
  send?: { queue: boolean } | undefined;
}

/**
 * Speech becomes ordinary text in the message as it is heard. Until the take is over, `range` is
 * the part that can still change. Words arrive about a second after they are said, so a message
 * sent while someone is speaking waits for the rest of them.
 */
export function useDictation({
  offered,
  value,
  onChange,
  onSend,
  field,
  files,
  scope,
  blocked,
}: {
  offered: boolean;
  value: string;
  onChange: (value: string) => void;
  /** Sends `value`. `queue`: for the next turn, where the page offers that. */
  onSend: (queue: boolean) => void;
  field: RefObject<ComposerField | null>;
  files: FileScope | undefined;
  /** Changes with the chat that the message is for. */
  scope: string;
  blocked: boolean;
}) {
  const { client } = useSession();
  const sampleRate = useWorkspaceCatalog(offered).data?.transcription?.sampleRate;
  const [state, setState] = useState<DictationState>("idle");
  const [sending, setSending] = useState(false);
  /** Shown until the message it was about changes. */
  const [problem, setProblem] = useState<{ text: string; value: string }>();
  const [around, setAround] = useState({ before: "", after: "" });
  const take = useRef<Take | null>(null);
  /** One entry per piece of audio, for the waveform. */
  const levels = useRef<number[]>([]);

  const write = useEffectEvent((current: Take, text: string) => {
    if (take.current !== current) return;
    const { before, after } = current;
    const start = before && !/\s$/.test(before) ? " " : "";
    const end = after && !/^\s/.test(after) ? " " : "";
    const room = promptLimit - before.length - after.length - start.length - end.length;
    const next = text ? before + start + text.slice(0, room) + end + after : before + after;
    current.wrote = [...current.wrote.slice(-20), next];
    onChange(next);
    if (text.length > room) {
      setProblem({ text: "Your message has reached its longest.", value: next });
      settle();
    }
  });

  /** Keeps what is in the box as it stands and lets go of the microphone and the connection. */
  function settle() {
    const current = take.current;
    if (!current) return;
    take.current = null;
    current.line?.cancel();
    current.microphone?.close();
    if (current.recording) playTone(current.audio, "stop");
    current.recording = false;
    // The tone may still be ringing.
    setTimeout(() => void current.audio.close().catch(() => undefined), TONE_MS);
    setState("idle");
    setSending(false);
  }
  /** Stops listening. The rest of the words follow, and then `onDone`. */
  function finish(current: Take) {
    if (!current.recording) return;
    current.recording = false;
    playTone(current.audio, "stop");
    setState("finishing");
    void current.microphone?.finish().then(() => current.line?.stop());
  }
  /** Keeps the message here, also when it was about to be sent. */
  function stop() {
    const current = take.current;
    if (!current) return;
    // Still asking for permission: nothing has been said yet.
    if (!current.line) return settle();
    current.send = undefined;
    setSending(false);
    finish(current);
  }
  function send(queue = false) {
    const current = take.current;
    if (!current?.line) {
      settle();
      onSend(queue);
    } else if (!current.send) {
      current.send = { queue };
      setSending(true);
      finish(current);
    }
  }
  const deliver = useEffectEvent((queue: boolean) => {
    if (value.trim()) onSend(queue);
    else setProblem({ text: "Nothing was heard. Check your microphone and try again.", value });
  });

  async function start() {
    if (take.current || !sampleRate || blocked) return;
    setProblem(undefined);
    const at = selectionEnd(field.current) ?? value.length;
    // Created during the click, or the browser keeps it silent.
    const current: Take = {
      audio: new AudioContext(),
      before: value.slice(0, at),
      after: value.slice(at),
      wrote: [value],
      recording: false,
    };
    take.current = current;
    levels.current = [];
    setAround({ before: current.before, after: current.after });
    setState("starting");
    try {
      const microphone = await openMicrophone(
        current.audio,
        sampleRate,
        (pcm, level) => {
          current.line?.send(pcm);
          levels.current.push(level);
        },
        () => finish(current),
      );
      // Sent, closed or left while the browser was asking.
      if (take.current !== current) return microphone.close();
      current.microphone = microphone;
    } catch (error) {
      if (take.current !== current) return;
      settle();
      setProblem({ text: microphoneProblem(error), value: current.wrote.at(-1)! });
      track("Dictation Failed", { at: "microphone" });
      return;
    }
    current.line = client.dictate(
      {
        onText: (text) => write(current, text),
        onDone(text, cut) {
          if (take.current !== current) return;
          // The page sends the text it last drew, so the final words have to be drawn first.
          flushSync(() => {
            write(current, text);
            // Not while the message is too long to hold all that was said.
            if (take.current !== current) current.send = undefined;
            settle();
            if (cut) setProblem({ text: CUT[cut], value: current.wrote.at(-1)! });
          });
          track("Dictation Used", { cut_short: cut, sent: !!current.send && !cut });
          if (current.send && !cut) deliver(current.send.queue);
        },
        onError(message) {
          if (take.current !== current) return;
          settle();
          setProblem({ text: message, value: current.wrote.at(-1)! });
          track("Dictation Failed", { at: "transcription" });
        },
      },
      dictationFiles(files),
    );
    current.recording = true;
    playTone(current.audio, "start");
    setState("recording");
  }

  const letGo = useEffectEvent(settle);
  const changed = useEffectEvent((value: string) => {
    if (take.current && !take.current.wrote.includes(value)) settle();
  });
  // Another chat's message, or one that was sent, cleared or replaced.
  useLayoutEffect(() => changed(value), [value]);
  useLayoutEffect(() => () => letGo(), [scope]);
  useEffect(() => {
    if (blocked) letGo();
  }, [blocked]);
  useEffect(() => setProblem(undefined), [scope]);

  const { before, after } = around;
  const from = value.startsWith(before) ? before.length : value.length;
  return {
    offered: offered && !!sampleRate,
    state,
    problem: problem?.value === value ? problem.text : undefined,
    levels,
    /** Where the dictated words are in `value`, up to and including the moment they are final. */
    range: { start: from, end: Math.max(from, value.length - after.length) },
    /** The last words are still coming, and then the message goes out. */
    sending,
    start: () => void start(),
    stop,
    send,
    settle,
  };
}
