import { useEffect, useRef, useState } from "react";
import { CHANGELOG, changelogKey, readSeen, writeSeen } from "@/changelog";
import { track } from "@/lib/analytics";
import { API_BASE_URL, useSession } from "@/lib/session";

const ALL = CHANGELOG.map((entry) => entry.id);

export function useChangelog() {
  const { user } = useSession();
  const key = changelogKey(API_BASE_URL, user.email);
  const [seen, setSeen] = useState(() => readSeen(key) ?? ALL);
  /** What takes the focus back on closing. */
  const opener = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  /** New when the window was opened, and not read since. */
  const [fresh, setFresh] = useState<readonly string[]>([]);

  useEffect(() => {
    if (!readSeen(key)) writeSeen(key, ALL);
  }, [key]);

  // Opening it in one tab clears the count in the others.
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key) setSeen(readSeen(key) ?? ALL);
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);

  const unseen = CHANGELOG.filter((entry) => !seen.includes(entry.id));

  function select(id: string | null) {
    setSelected(id);
    setFresh((ids) => ids.filter((other) => other !== id));
  }

  return {
    unseen,
    open,
    opener,
    expanded,
    setExpanded,
    selected,
    select,
    fresh,
    show: (id: string | null = null, from: HTMLElement | null = null) => {
      track("Changelog Opened", { unread: unseen.length });
      opener.current = from;
      setFresh((ids) =>
        [...ids, ...unseen.map((entry) => entry.id)].filter((other) => other !== id),
      );
      setSelected(id);
      setExpanded(false);
      setOpen(true);
      setSeen(writeSeen(key, ALL));
    },
    close: () => {
      setOpen(false);
      setExpanded(false);
    },
  };
}

export type Changelog = ReturnType<typeof useChangelog>;
