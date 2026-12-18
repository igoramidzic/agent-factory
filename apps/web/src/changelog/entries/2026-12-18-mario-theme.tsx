import { PaletteIcon } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { PreviewTheme, ThemeSwatch } from "@/components/themes";
import { Button } from "@/components/ui/button";

function Demo() {
  const preview = useContext(PreviewTheme);
  const [on, setOn] = useState(false);
  useEffect(() => () => preview(), [preview]);
  return (
    <div className="grid gap-2 border bg-card p-3">
      <div className="flex items-center gap-2">
        <ThemeSwatch theme="mario" />
        <span className="font-medium">Mario</span>
      </div>
      <p className="text-muted-foreground">
        Previews until you close this. Keep it from the Theme menu.
      </p>
      <Button
        variant={on ? "secondary" : "default"}
        aria-pressed={on}
        className="justify-self-start"
        onClick={() => {
          preview(on ? undefined : "mario");
          setOn(!on);
        }}
      >
        {on ? "Back to my theme" : "Let’s-a go"}
      </Button>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 11,
  icon: PaletteIcon,
  title: "A Mario theme",
  summary: "Sky-blue pages, cap-red buttons, pipe-green success and coin-gold highlights.",
  points: [
    "Pick Mario from the Theme menu or the command palette.",
    "Every color stays easy to read against the sky.",
  ],
  Demo,
  action: { label: "Choose a theme", to: "palette" },
};
