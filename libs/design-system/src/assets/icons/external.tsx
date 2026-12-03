import type { ReactNode } from "react";

/** A box with an arrow leaving its top-right corner — "opens another page". */
export const external: ReactNode = (
  <>
    <path d="M14 4h6v6" />
    <path d="M20 4l-9 9" />
    <path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
  </>
);
