import { useEffect, useState } from "react";
import { CHANGELOG, changelogKey, readSeen, writeSeen } from "@/changelog";
import { API_BASE_URL, useSession } from "@/lib/session";

const ALL = CHANGELOG.map((entry) => entry.id);

export function useChangelog() {
  const { user } = useSession();
  const key = changelogKey(API_BASE_URL, user.email);
  // To someone who has just arrived everything is new, and the tour covers it.
  const newcomer = user.onboardingCompleted === false;
  const [seen, setSeen] = useState(() => readSeen(key) ?? (newcomer ? ALL : []));
  /** Counts the times it was asked for, so asking again brings the open window back up. */
  const [shown, setShown] = useState(0);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  /** New when the window was opened, and not read since. */
  const [fresh, setFresh] = useState<readonly string[]>([]);

  useEffect(() => {
    if (newcomer && !readSeen(key)) writeSeen(key, ALL);
  }, [key, newcomer]);

  // Dismissing it in one tab dismisses it in the others.
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key) setSeen(readSeen(key) ?? []);
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);

  const unseen = CHANGELOG.filter((entry) => !seen.includes(entry.id));
  const dismiss = () => setSeen(writeSeen(key, ALL));

  function select(id: string | null) {
    setSelected(id);
    setFresh((ids) => ids.filter((other) => other !== id));
  }

  return {
    unseen,
    dismiss,
    open,
    shown,
    expanded,
    setExpanded,
    selected,
    select,
    fresh,
    show: (id: string | null = null) => {
      setFresh((ids) =>
        [...ids, ...unseen.map((entry) => entry.id)].filter((other) => other !== id),
      );
      setShown((count) => count + 1);
      setSelected(id);
      setExpanded(false);
      setOpen(true);
      dismiss();
    },
    close: () => {
      setOpen(false);
      setExpanded(false);
    },
  };
}

export type Changelog = ReturnType<typeof useChangelog>;
