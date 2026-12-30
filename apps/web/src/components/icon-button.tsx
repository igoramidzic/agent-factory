import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";

/**
 * A quiet button that is only an icon. Its label is what a screen reader says and what shows on
 * hover, unless a shorter `title` is enough beside what the button is about.
 */
export function IconButton({
  label,
  ...props
}: Omit<ComponentProps<typeof Button>, "aria-label" | "asChild"> & { label: string }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      {...props}
    />
  );
}
