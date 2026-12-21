import { CircleAlertIcon, CircleCheckIcon, InfoIcon, OctagonAlertIcon } from "lucide-react";
import { useTheme } from "next-themes";
import type { CSSProperties } from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import { isDarkTheme } from "@/lib/theme";

/** Sonner, themed with the app's tokens: square, quiet, status by icon. */
function Toaster(props: ToasterProps) {
  const { resolvedTheme } = useTheme();
  return (
    <Sonner
      theme={isDarkTheme(resolvedTheme) ? "dark" : "light"}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4 text-positive" />,
        info: <InfoIcon className="size-4 text-muted-foreground" />,
        warning: <CircleAlertIcon className="size-4 text-warning" />,
        error: <OctagonAlertIcon className="size-4 text-negative" />,
      }}
      // As tall as an action button, so a toast keeps its height when its button goes away.
      toastOptions={{ classNames: { content: "min-h-6 justify-center" } }}
      style={
        {
          fontFamily: "var(--font-sans)",
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as CSSProperties
      }
      {...props}
    />
  );
}

export { Toaster };
