import type { ReactNode } from "react";

export enum WideSplitTestId {
  Root = "wide-split-root",
  Aside = "wide-split-aside",
}

export interface WideSplitProps {
  children: ReactNode;
  /** Shown beneath `children`, or beside them once the container is ≥ 900px. */
  aside?: ReactNode;
  /** `balanced` (default): 1.3fr / 1fr. `side`: main | fixed 392px side column (detail pages). */
  layout?: "balanced" | "side";
}

/** Two blocks that stack in a narrow container and sit side by side (1.3fr / 1fr) from 900px. */
export function WideSplit({ children, aside, layout = "balanced" }: WideSplitProps) {
  return (
    <div className="@container" data-testid={WideSplitTestId.Root}>
      <div
        className={
          layout === "side"
            ? "flex flex-col gap-4 @[900px]:grid @[900px]:grid-cols-[minmax(0,1fr)_392px] @[900px]:items-start @[900px]:gap-5"
            : "@[900px]:grid @[900px]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] @[900px]:gap-6"
        }
      >
        <div className="min-w-0">{children}</div>
        {aside ? <div data-testid={WideSplitTestId.Aside}>{aside}</div> : null}
      </div>
    </div>
  );
}
