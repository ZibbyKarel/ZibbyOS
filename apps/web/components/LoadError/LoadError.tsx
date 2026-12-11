import { Button, EmptyState, Stack, Typography } from "@zibby/design-system";

export enum LoadErrorTestId {
  Root = "load-error",
  Retry = "load-error-retry",
  Detail = "load-error-detail",
}

export interface LoadErrorProps {
  title: string;
  description: string;
  /** When both are set, a retry button is shown (typically the query's `refetch`). */
  retryLabel?: string;
  onRetry?: () => void;
  /**
   * `card`: the full page / panel state. `block`: the one-row inline state for widget and
   * card bodies (rose dot + sentence + small retry) — same as `size="inline"`.
   */
  variant?: "card" | "block";
  /** `inline` renders the one-row state; wins over `variant`. */
  size?: "page" | "inline";
  /** Mono error line under the title (`card` only), e.g. `GET /api/budgets · 502`. */
  code?: string;
  /** Shows a ghost "detail" button next to retry. */
  detailLabel?: string;
  onDetail?: () => void;
}

/**
 * Honest "couldn't load" state — the error twin of {@link EmptyState}. Shown when a
 * catalog query *errors* (e.g. the API is unreachable) so an outage never reads as an
 * empty workspace ("no agents yet — create your first…") and never nudges the operator to
 * recreate entities that already exist. i18n-agnostic string props; reusable per surface.
 */
export function LoadError({
  title,
  description,
  retryLabel,
  onRetry,
  variant = "card",
  size,
  code,
  detailLabel,
  onDetail,
}: LoadErrorProps) {
  const inline = size ? size === "inline" : variant === "block";
  const retry =
    retryLabel && onRetry ? (
      <Button
        data-testid={LoadErrorTestId.Retry}
        icon="retry"
        intent={inline ? "ghost" : "primary"}
        onClick={onRetry}
        size={inline ? "sm" : undefined}
      >
        {retryLabel}
      </Button>
    ) : null;
  const detail =
    detailLabel && onDetail ? (
      <Button
        data-testid={LoadErrorTestId.Detail}
        intent="ghost"
        onClick={onDetail}
        size={inline ? "sm" : undefined}
      >
        {detailLabel}
      </Button>
    ) : null;
  const actions =
    retry || detail || (code && !inline) ? (
      <Stack align="center" gap="100">
        {code && !inline ? (
          <Typography mono type="micro" variant="tertiary">
            {code}
          </Typography>
        ) : null}
        <Stack direction="row" gap="100">
          {retry}
          {detail}
        </Stack>
      </Stack>
    ) : undefined;
  return (
    <EmptyState
      action={actions}
      body={description}
      data-testid={LoadErrorTestId.Root}
      icon="warn"
      role="alert"
      size={inline ? "inline" : "page"}
      title={title}
      tone="error"
    />
  );
}
