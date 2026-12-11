import {
  Button,
  EmptyState as DsEmptyState,
  type EmptyStateProps as DsEmptyStateProps,
  Stack,
  Typography,
} from "@zibby/design-system";
import type { IconName } from "@zibby/design-system";

export interface EmptyStateProps {
  glyph: IconName;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  hint?: string;
  size?: DsEmptyStateProps["size"];
}

/** App-flavoured empty state (glyph + primary action + mono path hint) over the DS {@link DsEmptyState}. */
export function EmptyState({
  glyph,
  title,
  description,
  actionLabel,
  onAction,
  hint,
  size,
}: EmptyStateProps) {
  const button = actionLabel ? (
    <Button
      icon="plus"
      intent={size === "inline" ? "ghost" : "primary"}
      onClick={onAction}
      size={size === "inline" ? "sm" : undefined}
    >
      {actionLabel}
    </Button>
  ) : null;
  return (
    <DsEmptyState
      action={
        button || hint ? (
          <Stack align="center" gap="100">
            {button}
            {hint && (
              <Typography mono size="sm" type="note" variant="tertiary">
                {hint}
              </Typography>
            )}
          </Stack>
        ) : undefined
      }
      body={description}
      icon={glyph}
      size={size}
      title={title}
    />
  );
}
