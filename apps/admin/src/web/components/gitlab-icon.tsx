import type { SVGProps } from "react";

/** GitLab's tanuki, in one colour; lucide no longer ships brand icons. */
export function GitlabIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="m23.6 9.6-.03-.09-3.27-8.53a.85.85 0 0 0-1.62.1l-2.2 6.76H7.53L5.32 1.08a.85.85 0 0 0-1.62-.1L.43 9.51l-.03.09a6.07 6.07 0 0 0 2.01 7.01l.01.01.03.02 4.98 3.73 2.46 1.86 1.5 1.13a1.01 1.01 0 0 0 1.22 0l1.5-1.13 2.46-1.86 5.01-3.75.01-.01a6.07 6.07 0 0 0 2.01-7.01Z" />
    </svg>
  );
}
