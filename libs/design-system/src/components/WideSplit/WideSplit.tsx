import type { ReactNode } from "react";

export enum WideSplitTestId {
  Root = "wide-split-root",
  Aside = "wide-split-aside",
}

export interface WideSplitProps {
  children: ReactNode;
  /** Shown beneath `children`, or beside them once the container is ≥ 900px. */
  aside?: ReactNode;
}

/** Two blocks that stack in a narrow container and sit side by side (1.3fr / 1fr) from 900px. */
export function WideSplit({ children, aside }: WideSplitProps) {
  return (
    <div className="@container" data-testid={WideSplitTestId.Root}>
      <div className="@[900px]:grid @[900px]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] @[900px]:gap-6">
        <div>{children}</div>
        {aside ? <div data-testid={WideSplitTestId.Aside}>{aside}</div> : null}
      </div>
    </div>
  );
}
