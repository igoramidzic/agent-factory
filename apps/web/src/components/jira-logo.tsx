import { forwardRef } from "react";
import type { LucideProps } from "lucide-react";

export const JiraLogo = forwardRef<SVGSVGElement, LucideProps & { brand?: boolean }>(
  function JiraLogo({ size = 24, className, style, brand = false }, ref) {
    return (
      <svg
        viewBox="0 0 32 32"
        ref={ref}
        width={size}
        height={size}
        className={className}
        style={style}
        aria-hidden="true"
      >
        {brand ? (
          <>
            <path fill="#1868db" d="M2 17h11a3 3 0 0 1 3 3v11a7 7 0 0 1-7-7 7 7 0 0 1-7-7Z" />
            <path fill="#0c66e4" d="M9 9h12a3 3 0 0 1 3 3v12a7 7 0 0 1-7-7 8 8 0 0 1-8-8Z" />
            <path fill="#388bff" d="M16 1h12a3 3 0 0 1 3 3v12a7 7 0 0 1-7-7 8 8 0 0 1-8-8Z" />
          </>
        ) : (
          <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
            {[0, 7.5, 15].map((offset) => (
              <path
                key={offset}
                transform={`translate(${-offset} ${offset})`}
                d="M18 3h9a2 2 0 0 1 2 2v9a5.5 5.5 0 0 1-5.5-5.5A5.5 5.5 0 0 1 18 3Z"
              />
            ))}
          </g>
        )}
      </svg>
    );
  },
);
