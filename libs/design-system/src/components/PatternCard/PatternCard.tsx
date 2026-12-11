import type { HTMLAttributes, Ref } from "react";
import { cn } from "../../utils/cn";
import { Button } from "../Button/Button";
import { Row } from "../Stack/Stack";
import { Tag } from "../Tag/Tag";
import { Typography } from "../Typography/Typography";

export enum PatternCardTestId {
  Root = "pattern-card-root",
  Scope = "pattern-card-scope",
  /** The small line under the number: the evidence label, or the "Accepted" tag. */
  Status = "pattern-card-status",
  Rule = "pattern-card-rule",
  /** The number column (evidence count). */
  Evidence = "pattern-card-evidence",
  Refs = "pattern-card-refs",
  /** One linked reference inside `Refs` (an evidence PR). */
  RefLink = "pattern-card-ref-link",
  Accept = "pattern-card-accept",
  Dismiss = "pattern-card-dismiss",
}

/** A mono reference: plain text, or a link to its evidence (opens in a new tab). */
export type PatternCardRef = string | { label: string; href: string };

export interface PatternCardProps extends Omit<HTMLAttributes<HTMLDivElement>, "className"> {
  /** Neutral scope tag, e.g. `"project · active"`. */
  scope: string;
  /** The learned rule's one imperative sentence. */
  rule: string;
  /** How many review comments back the rule — the big number. */
  count: number;
  /** Under the number, e.g. `"evidence"`. */
  countLabel: string;
  /** Promoted: the number is muted and an emerald tag replaces the label. */
  accepted?: boolean;
  acceptedLabel?: string;
  /** Mono references (PR numbers) on the meta line; an object form links to the evidence. */
  refs?: readonly PatternCardRef[];
  /** Present while the rule is still actionable; omitted once accepted/dismissed. */
  onAccept?: () => void;
  onDismiss?: () => void;
  acceptLabel?: string;
  dismissLabel?: string;
  ref?: Ref<HTMLDivElement>;
}

/**
 * One learned review pattern as a list row (spec "Patterns"): a 76px number column (evidence
 * count + label, or muted with an "Accepted" tag), the rule text with a meta line (neutral scope
 * tag, mono PR references) and the ghost action. Rows stack inside one card with hairlines
 * between them. Nothing changes until the operator accepts (Law 1) — a presentation shell only.
 */
export function PatternCard({
  scope,
  rule,
  count,
  countLabel,
  accepted = false,
  acceptedLabel = "Accepted",
  refs = [],
  onAccept,
  onDismiss,
  acceptLabel = "Accept as rule",
  dismissLabel = "Dismiss",
  ref,
  ...rest
}: PatternCardProps) {
  return (
    <div
      className="grid grid-cols-[76px_minmax(0,1fr)] items-start gap-x-4 gap-y-2 border-b border-line px-4 py-3.5 last:border-b-0 sm:grid-cols-[76px_minmax(0,1fr)_auto]"
      data-testid={PatternCardTestId.Root}
      ref={ref}
      {...rest}
    >
      <div className="flex flex-col items-start gap-1" data-testid={PatternCardTestId.Evidence}>
        <span
          className={cn(
            "text-[26px] leading-none font-light tabular-nums",
            accepted ? "text-ink-3" : "text-ink",
          )}
        >
          {count}
        </span>
        {accepted ? (
          <Tag data-testid={PatternCardTestId.Status} tone="done">
            {acceptedLabel}
          </Tag>
        ) : (
          <Typography data-testid={PatternCardTestId.Status} type="labelSm" variant="tertiary">
            {countLabel}
          </Typography>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        <Typography data-testid={PatternCardTestId.Rule} type="bodySm">
          {rule}
        </Typography>
        <Row wrap align="center" gap="75">
          <Tag data-testid={PatternCardTestId.Scope} tone="neutral">
            {scope}
          </Tag>
          {refs.length > 0 && (
            <Typography mono data-testid={PatternCardTestId.Refs} type="labelSm" variant="tertiary">
              {refs.map((r, i) => (
                <span key={typeof r === "string" ? r : r.href}>
                  {i > 0 && " · "}
                  {typeof r === "string" ? (
                    r
                  ) : (
                    <a
                      className="underline-offset-2 hover:text-ink hover:underline"
                      data-testid={PatternCardTestId.RefLink}
                      href={r.href}
                      rel="noreferrer"
                      target="_blank"
                    >
                      {r.label}
                    </a>
                  )}
                </span>
              ))}
            </Typography>
          )}
        </Row>
      </div>
      {(onAccept || onDismiss) && (
        <Row gap="100">
          {onAccept && (
            <Button
              data-testid={PatternCardTestId.Accept}
              intent="ghost"
              onClick={onAccept}
              size="sm"
            >
              {acceptLabel}
            </Button>
          )}
          {onDismiss && (
            <Button
              data-testid={PatternCardTestId.Dismiss}
              intent="secondary"
              onClick={onDismiss}
              size="sm"
            >
              {dismissLabel}
            </Button>
          )}
        </Row>
      )}
    </div>
  );
}
