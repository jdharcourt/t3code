import type { SVGProps } from "react";

export function WaypostMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 16 16" fill="currentColor">
      <path d="M7 0h2v2h4v1h1v1h1v1h-1v1h-1v1H9v2H7V7H2V2h5z" fill="var(--color-waypost-ink)" />
      <path d="M3 8h10v5H9v3H7v-3H3v-1H2v-1H1v-1h1V9h1z" />
    </svg>
  );
}
