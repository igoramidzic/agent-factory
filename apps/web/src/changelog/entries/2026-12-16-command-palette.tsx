import { CommandIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { useContext, useEffect } from "react";
import type { ChangelogNote } from "@/changelog";
import { PreviewTheme, ThemeSwatch } from "@/components/themes";
import { THEME_LABELS, THEMES } from "@/lib/theme";

function Demo() {
  const { theme, setTheme } = useTheme();
  const preview = useContext(PreviewTheme);
  useEffect(() => () => preview(), [preview]);
  return (
    <div className="border border-foreground/30 bg-card p-3 shadow-sm">
      <p className="mb-2 text-muted-foreground">Hover to try a theme. Click to keep it.</p>
      <div className="grid grid-cols-2 gap-1.5" onPointerLeave={() => preview()}>
        {THEMES.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={name === theme}
            onPointerEnter={(event) => event.pointerType === "mouse" && preview(name)}
            onClick={() => {
              preview();
              setTheme(name);
            }}
            className="flex min-w-0 cursor-pointer items-center gap-2 border px-2 py-1 text-left text-[0.8125rem] outline-none hover:border-foreground focus-visible:ring-1 focus-visible:ring-ring aria-pressed:border-foreground aria-pressed:bg-muted"
          >
            <ThemeSwatch theme={name} /> <span className="truncate">{THEME_LABELS[name]}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 2,
  icon: CommandIcon,
  title: "A command palette, and a theme for everyone",
  summary: "Press ⌘K or Ctrl K anywhere to find a task, jump to a page or change the theme.",
  points: [
    "Type a few letters of a task’s title to open it.",
    "Browse twelve themes and watch the app change as you go.",
    "Open this changelog any time by typing “what’s new”.",
  ],
  Demo,
  action: { label: "Open the palette", to: "palette" },
};
