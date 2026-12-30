import type { ReactNode } from "react";

/** One choice in a form, with what it means under it. */
export function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string | undefined;
  /** Without it, what is in here names itself. */
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid content-start justify-items-start gap-1.5">
      {htmlFor ? (
        <label htmlFor={htmlFor} className="font-medium">
          {label}
        </label>
      ) : (
        <span className="font-medium">{label}</span>
      )}
      {children}
      {hint && <p className="text-muted-foreground">{hint}</p>}
    </div>
  );
}
