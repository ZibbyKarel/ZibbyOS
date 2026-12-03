"use client";

import type { InboxPr } from "@zibby/contracts";
import { PrActionButtons } from "./PrActionButtons";

export { hasPrActions } from "../state/prActions";
export {
  PrActionsTestId,
  REVIEW_MODES,
  REVIEW_MODE_STORAGE_KEY,
  type PrReviewMode,
} from "./PrActionButtons";

export interface PrActionsProps {
  pr: InboxPr;
  /** What the PR sits on (`prBaseLabel`): `#12` or a branch — "Rebase on …". */
  baseLabel: string;
  /** The whole stack the PR belongs to (2+ PRs), bottom first. */
  stack?: readonly InboxPr[];
}

/** A PR card's action row — see `PrActionButtons` for the behavior. */
export function PrActions({ pr, baseLabel, stack }: PrActionsProps) {
  return <PrActionButtons baseLabel={baseLabel} pr={pr} {...(stack ? { stack } : {})} />;
}
