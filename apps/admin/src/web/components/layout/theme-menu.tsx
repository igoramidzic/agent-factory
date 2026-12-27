import { MonitorIcon, MoonIcon, SunIcon, type LucideIcon } from "lucide-react";
import { setTheme, THEMES, useTheme, type Theme } from "@/lib/theme";
import { cn } from "@/lib/utils";

const LOOKS: Record<Theme, { label: string; icon: LucideIcon }> = {
  system: { label: "As the system", icon: MonitorIcon },
  light: { label: "Light", icon: SunIcon },
  dark: { label: "Dark", icon: MoonIcon },
};

export function ThemeMenu() {
  const theme = useTheme();
  return (
    <div role="group" aria-label="Theme" className="flex">
      {THEMES.map((name) => {
        const { label, icon: Icon } = LOOKS[name];
        return (
          <button
            key={name}
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={name === theme}
            onClick={() => setTheme(name)}
            className={cn(
              "grid size-7 place-items-center text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
              "aria-pressed:bg-foreground/[0.08] aria-pressed:text-foreground",
            )}
          >
            <Icon aria-hidden="true" className="size-4" />
          </button>
        );
      })}
    </div>
  );
}
