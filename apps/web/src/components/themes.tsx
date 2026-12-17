import { MonitorIcon } from "lucide-react";
import { ThemeProvider } from "next-themes";
import { createContext, useState, type ReactNode } from "react";
import { THEMES, type Theme } from "@/lib/theme";

// Keep the saved preference intact while browsing themes in the palette.
export const PreviewTheme = createContext<(theme?: Theme) => void>(() => {});
const names = [...THEMES];

export function AppThemes({ children }: { children: ReactNode }) {
  const [preview, setPreview] = useState<Theme>();
  return (
    <PreviewTheme.Provider value={setPreview}>
      <ThemeProvider
        attribute="class"
        themes={names}
        forcedTheme={preview}
        defaultTheme="system"
        enableSystem
        enableColorScheme={false}
        disableTransitionOnChange
      >
        {children}
      </ThemeProvider>
    </PreviewTheme.Provider>
  );
}

export function ThemeSwatch({ theme }: { theme: Theme }) {
  if (theme === "system") return <MonitorIcon className="mx-1.5 size-4" />;
  return (
    <span
      aria-hidden="true"
      className={`${theme} flex h-5 w-7 shrink-0 flex-col justify-center gap-0.5 border border-input bg-background px-1`}
    >
      <span className="h-0.5 w-3 bg-primary" />
      <span className="ml-1 h-0.5 bg-info" />
      <span className="ml-1 h-0.5 w-2 bg-positive" />
    </span>
  );
}
