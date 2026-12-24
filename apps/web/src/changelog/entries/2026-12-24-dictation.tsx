import { composerMentions } from "@af/core/api-contract";
import { MicIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { DictatedText, MicrophoneButton, Waveform } from "@/components/dictation";

/** The same sentence as it is heard, and as it is tidied. */
const heard = [
  "Um, in",
  "Um, in migration dot",
  "Um, in migration dot sequel, add",
  'In @"db/migration.sql", add a table for',
  'In @"db/migration.sql", add a table for the jason',
  'In @"db/migration.sql", add a table for the JSON exports.',
];
const STEP_MS = 800;

function Demo() {
  const [step, setStep] = useState(0);
  const [listening, setListening] = useState(false);
  const levels = useRef<number[]>([]);
  useEffect(() => {
    if (!listening) return;
    levels.current = [];
    const words = setInterval(() => setStep((step) => Math.min(step + 1, heard.length)), STEP_MS);
    const sound = setInterval(() => {
      const beat = levels.current.length;
      const quiet = beat % 11 > 7 || beat * 80 > heard.length * STEP_MS;
      levels.current.push(quiet ? 0 : 0.35 + 0.3 * Math.abs(Math.sin(beat * 1.7)));
    }, 80);
    return () => {
      clearInterval(words);
      clearInterval(sound);
    };
  }, [listening]);
  const text = heard[(listening ? step : step && heard.length) - 1] ?? "";
  return (
    <div className="border bg-card dark:bg-muted">
      <DictatedText
        aria-label="Example dictation"
        value={text}
        range={{ start: listening ? 0 : text.length, end: text.length }}
        tokens={composerMentions(text)}
        placeholder={listening ? "Listening…" : text ? "" : "Select the microphone"}
        live={listening}
        className="min-h-18 px-3 py-3 text-sm"
      />
      <div className="flex min-h-10 items-center justify-end gap-1 px-2 pb-2">
        {listening && <Waveform levels={levels} className="mx-1" />}
        <MicrophoneButton
          state={listening ? "recording" : "idle"}
          onStart={() => {
            setStep(0);
            setListening(true);
          }}
          onStop={() => setListening(false)}
        />
      </div>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 4,
  icon: MicIcon,
  title: "Dictate your messages",
  summary: "Select the microphone in the message box and talk. Your words appear as you speak.",
  points: [
    "Filler words disappear, corrections are applied and coding terms are spelled the usual way.",
    "Say a file name, such as “migration dot sequel”, to mention that file from the chat’s projects.",
    "Stop to edit the text, or send right away. Your last words are included either way.",
  ],
  Demo,
  action: { label: "New chat", to: "/" },
};
