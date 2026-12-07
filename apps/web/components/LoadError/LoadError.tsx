import { Button, Card, Container, Icon, Stack, Typography } from "@zibby/design-system";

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
  /** `block`: rose-tinted inline block (alert icon, title, optional mono code, retry + detail buttons) for widget bodies. */
  variant?: "card" | "block";
  /** Mono error line under the title (`block` only), e.g. `GET /api/budgets · 502`. */
  code?: string;
  /** Shows a ghost "detail" button next to retry (`block` only). */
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
  code,
  detailLabel,
  onDetail,
}: LoadErrorProps) {
  if (variant === "block") {
    return (
      <Container padding={["75", "150"]}>
        <Card data-testid={LoadErrorTestId.Root} role="alert" tone="error">
          <Container padding="150">
            <Stack align="start" direction="row" gap="150">
              <Icon name="warn" size="md" tone="bad" />
              <Stack gap="75">
                <Typography type="label" variant="primary" weight="medium">
                  {title}
                </Typography>
                {code ? (
                  <Typography mono type="micro" variant="tertiary">
                    {code}
                  </Typography>
                ) : null}
                <Typography type="bodySm" variant="secondary">
                  {description}
                </Typography>
                <Stack direction="row" gap="100">
                  {retryLabel && onRetry ? (
                    <Button
                      data-testid={LoadErrorTestId.Retry}
                      icon="retry"
                      intent="secondary"
                      onClick={onRetry}
                      size="sm"
                    >
                      {retryLabel}
                    </Button>
                  ) : null}
                  {detailLabel && onDetail ? (
                    <Button
                      data-testid={LoadErrorTestId.Detail}
                      intent="ghost"
                      onClick={onDetail}
                      size="sm"
                    >
                      {detailLabel}
                    </Button>
                  ) : null}
                </Stack>
              </Stack>
            </Stack>
          </Container>
        </Card>
      </Container>
    );
  }
  return (
    <Card background="panel" borderStyle="dashed" data-testid={LoadErrorTestId.Root}>
      <Container padding={["500", "300"]} textAlign="center">
        <Stack align="center" gap="150">
          <Icon name="warn" size="xl" tone="warn" />
          <Typography size="3xl" type="title" weight="semibold">
            {title}
          </Typography>
          <Container maxWidth="28rem">
            <Typography mono leading="relaxed" size="base" type="note" variant="secondary">
              {description}
            </Typography>
          </Container>
          {retryLabel && onRetry && (
            <Button
              data-testid={LoadErrorTestId.Retry}
              icon="retry"
              intent="primary"
              onClick={onRetry}
            >
              {retryLabel}
            </Button>
          )}
        </Stack>
      </Container>
    </Card>
  );
}
