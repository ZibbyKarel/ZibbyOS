import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";

export enum RowRevealTestId {
  Group = "row-reveal-group",
  Actions = "row-reveal-actions",
}

export interface RowRevealGroupProps extends Omit<HTMLAttributes<HTMLDivElement>, "className"> {
  children?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}

/**
 * The hover / focus scope of a list row: {@link RowRevealActions} inside it show while the
 * pointer is over the row or focus is anywhere in it. A named group (`group/row`), so nested
 * `group-hover` users (Copyable, …) are unaffected.
 */
export function RowRevealGroup({ children, ref, ...rest }: RowRevealGroupProps) {
  return (
    <div className="group/row" data-testid={RowRevealTestId.Group} ref={ref} {...rest}>
      {children}
    </div>
  );
}

export interface RowRevealActionsProps extends Omit<HTMLAttributes<HTMLDivElement>, "className"> {
  children?: ReactNode;
  /** Keep the actions visible (the selected row, a run in flight). */
  always?: boolean;
  ref?: Ref<HTMLDivElement>;
}

/**
 * A row's actions, revealed on hover or focus-within of the enclosing {@link RowRevealGroup}
 * and always visible on touch screens (`hover: none`). Hidden by opacity only, so the
 * buttons stay in the tab order and focusing one reveals them.
 */
export function RowRevealActions({
  children,
  always = false,
  ref,
  ...rest
}: RowRevealActionsProps) {
  return (
    <div
      className={cn(
        !always &&
          "opacity-0 transition-opacity motion-reduce:transition-none group-focus-within/row:opacity-100 group-hover/row:opacity-100 [@media(hover:none)]:opacity-100",
      )}
      data-revealed={always || undefined}
      data-testid={RowRevealTestId.Actions}
      ref={ref}
      {...rest}
    >
      {children}
    </div>
  );
}
