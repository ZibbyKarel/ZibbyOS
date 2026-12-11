import { EmptyState, WidgetSkeleton } from "@zibby/design-system";

export enum LoadingStateTestId {
  Root = "loading-state",
}

export interface LoadingStateProps {
  /** Accessible "Loading…" label (visible only in the inline size). */
  label: string;
  /** `page` (default): row skeleton with `role=status`. `inline`: 12px spinner + label in one row. */
  size?: "page" | "inline";
}

/**
 * The loading twin of {@link EmptyState} / {@link LoadError} — shown while a list query is
 * still pending, so a cold load never flashes the empty state's "create your first…" before
 * the data arrives. Page size is a pulsing row skeleton (off under reduced motion).
 */
export function LoadingState({ label, size = "page" }: LoadingStateProps) {
  if (size === "inline") {
    return (
      <EmptyState
        aria-live="polite"
        data-testid={LoadingStateTestId.Root}
        role="status"
        size="inline"
        title={label}
        tone="busy"
      />
    );
  }
  // ponytail: the generic "lines" silhouette stands in for per-screen skeletons; add a shape when a screen needs its own.
  return (
    <div data-testid={LoadingStateTestId.Root}>
      <WidgetSkeleton kind="lines" label={label} />
    </div>
  );
}
