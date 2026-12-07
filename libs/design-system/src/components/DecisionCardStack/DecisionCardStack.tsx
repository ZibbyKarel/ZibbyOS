"use client";

import { Children, type ReactNode, useState } from "react";
import { Button } from "../Button/Button";

export enum DecisionCardStackTestId {
  Root = "decision-card-stack-root",
  Peek = "decision-card-stack-peek",
  More = "decision-card-stack-more",
}

export interface DecisionCardStackProps {
  /** The decision cards, most important first. */
  children: ReactNode;
  /** Label of the "show the rest" button in the narrow stack. Default `+N more`. */
  moreLabel?: (hidden: number) => string;
}

/**
 * Decision cards as a stack: narrow container → the first card with two "peek" slivers beneath
 * and a "+N" button that reveals the rest; container ≥ 900px → all cards in 3 columns.
 * Driven by container queries, so it follows the widget's width, not the viewport's.
 */
export function DecisionCardStack({
  children,
  moreLabel = (n) => `+${n} more`,
}: DecisionCardStackProps) {
  const [open, setOpen] = useState(false);
  const items = Children.toArray(children);
  const hidden = items.length - 1;
  const collapsed = !open && hidden > 0;
  return (
    <div className="@container" data-testid={DecisionCardStackTestId.Root}>
      <div className="relative pb-[18px] @[900px]:grid @[900px]:grid-cols-3 @[900px]:gap-3 @[900px]:pb-2">
        {items.map((child, i) => (
          <div className={collapsed && i > 0 ? "hidden @[900px]:block" : undefined} key={i}>
            {child}
          </div>
        ))}
        {collapsed ? (
          <>
            <span
              aria-hidden
              className="absolute right-[24px] bottom-[6px] left-[24px] h-[20px] rounded-b-[10px] border border-t-0 border-line bg-panel-2 opacity-70 @[900px]:hidden"
              data-testid={DecisionCardStackTestId.Peek}
            />
            <span
              aria-hidden
              className="absolute right-[36px] bottom-0 left-[36px] h-[20px] rounded-b-[10px] border border-t-0 border-line bg-panel-2 opacity-40 @[900px]:hidden"
              data-testid={DecisionCardStackTestId.Peek}
            />
          </>
        ) : null}
      </div>
      {collapsed ? (
        <div className="px-[10px] pb-[4px] @[900px]:hidden">
          <Button
            data-testid={DecisionCardStackTestId.More}
            intent="ghost"
            onClick={() => setOpen(true)}
            size="sm"
          >
            {moreLabel(hidden)}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
