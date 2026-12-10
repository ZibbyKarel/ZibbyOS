"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { InboxPr, PrReviewLevel } from "@zibby/contracts";
import {
  Button,
  Checkbox,
  Container,
  DropDownButton,
  HoldButton,
  Row,
  StatusDot,
  Tag,
  TextLink,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { OperatorTokenNotice } from "../../ai-providers";
import { useMergeProjectPrMutation } from "../../projects/mutations";
import { isOperatorTokenError } from "../../../state/operatorToken";
import {
  useAddressInboxPrCommentsMutation,
  useFixInboxPrCiMutation,
  useRebaseInboxPrMutation,
  useReviewInboxPrMutation,
  useUpdateInboxPrStackMutation,
} from "../mutations";
import { getInboxPrsQueryKey } from "../queries/useInboxPrsQuery";
import { useSessionFlags } from "../useSessionFlags";
import {
  type Run,
  hasPrActions,
  inFlight,
  isFix,
  isFixCi,
  isMerge,
  isRebase,
  isReview,
  runsOf,
} from "../state/prActions";
import { NavLink } from "./links";

export enum PrActionsTestId {
  Review = "inbox-pr-review",
  Address = "inbox-pr-address-comments",
  FixCi = "inbox-pr-fix-ci",
  Rebase = "inbox-pr-rebase",
  UpdateStack = "inbox-pr-update-stack",
  Running = "inbox-pr-running",
  Failed = "inbox-pr-failed",
  Merge = "inbox-pr-merge",
  DeleteBranch = "inbox-pr-delete-branch",
  Message = "inbox-pr-action-message",
  AutoMarker = "inbox-pr-auto",
}

/** The review modes the menu offers (`thorough` stays in the API for old clients only). */
export type PrReviewMode = Exclude<PrReviewLevel, "thorough">;
export const REVIEW_MODES: readonly PrReviewMode[] = ["quick", "tested", "browser"];
export const REVIEW_MODE_STORAGE_KEY = "zibby-inbox-pr-review-mode";

export type PrUpdateMethod = "merge" | "rebase";
export const UPDATE_METHODS: readonly PrUpdateMethod[] = ["merge", "rebase"];
export const UPDATE_METHOD_STORAGE_KEY = "zibby-inbox-pr-update-method";

const taskHref = (id: string) => `/work/tasks/${encodeURIComponent(id)}`;

export interface PrActionButtonsProps {
  pr: InboxPr;
  /** What the PR sits on (`prBaseLabel`): `#12` or a branch. */
  baseLabel: string;
  /** Leave "Fix CI" out — the PR detail renders `PrFixCiButton` in its checks summary instead. */
  hideFixCi?: boolean;
  /** Leave "Address comments" out — the PR detail renders `PrAddressButton` in its discussion summary instead. */
  hideAddress?: boolean;
  /** The whole stack the PR belongs to, bottom first (this PR included) — shown only when it has 2+ PRs. */
  stack?: readonly InboxPr[];
}

export interface PrFixCiButtonProps {
  pr: InboxPr;
}

export interface PrAddressButtonProps {
  pr: InboxPr;
}

/**
 * "Address review comments" — a `pr-address-comments` task (ZIBBY fast-forwards the fixes, never
 * force: right away for `Addressed: all`, after a Tier-3 approval otherwise). Renders nothing
 * unless `isFix` and no ZIBBY run of the PR is in flight (the running label replaces it).
 */
export function PrAddressButton({ pr }: PrAddressButtonProps) {
  const t = useTranslations("inboxPage.prs.actions");
  const address = useAddressInboxPrCommentsMutation();
  const [message, setMessage] = useState<string | null>(null);
  if (!isFix(pr) || runsOf(pr).some(inFlight) || address.isSuccess) return null;
  const onAddress = () =>
    address.mutate(
      { body: { projectId: pr.projectId, repo: pr.repo, number: pr.number, title: pr.title } },
      {
        onSuccess: () => setMessage(null),
        onError: (err) =>
          setMessage(
            "status" in err && err.status === 422
              ? t("addressRefused", { reason: err.body.message })
              : t("addressFailed"),
          ),
      },
    );
  return (
    <>
      <Button
        data-testid={PrActionsTestId.Address}
        disabled={address.isPending}
        intent="primary"
        loading={address.isPending}
        onClick={onAddress}
        size="sm"
      >
        {t("address")}
      </Button>
      {message && (
        <Typography data-testid={PrActionsTestId.Message} type="label" variant="secondary">
          {message}
        </Typography>
      )}
    </>
  );
}

/**
 * "Fix CI" — a `pr-fix-ci` task. ZIBBY fast-forwards the fix (never force) — right away for
 * `Fixed: all` on my own PR (Tier-2), after a Tier-3 approval otherwise. Renders nothing unless
 * `isFixCi` and no ZIBBY run of the PR is in flight.
 */
export function PrFixCiButton({ pr }: PrFixCiButtonProps) {
  const t = useTranslations("inboxPage.prs.actions");
  const fixCi = useFixInboxPrCiMutation();
  const [message, setMessage] = useState<string | null>(null);
  // `isSuccess`: the task exists, so the button stays gone until the refetch shows its run.
  if (!isFixCi(pr) || runsOf(pr).some(inFlight) || fixCi.isSuccess) return null;
  const onFixCi = () =>
    fixCi.mutate(
      { body: { projectId: pr.projectId, repo: pr.repo, number: pr.number, title: pr.title } },
      {
        onSuccess: () => setMessage(null),
        onError: (err) =>
          setMessage(
            "status" in err && err.status === 422
              ? t("fixCiRefused", { reason: err.body.message })
              : t("fixCiFailed"),
          ),
      },
    );
  return (
    <>
      <Button
        data-testid={PrActionsTestId.FixCi}
        disabled={fixCi.isPending}
        intent="primary"
        loading={fixCi.isPending}
        onClick={onFixCi}
        size="sm"
      >
        {t("fixCi")}
      </Button>
      {message && (
        <Typography data-testid={PrActionsTestId.Message} type="label" variant="secondary">
          {message}
        </Typography>
      )}
    </>
  );
}

/**
 * A PR card's action row, each an explicit operator click (only my PRs get anything but Review):
 * - a review request → split "Review · <mode>": the primary click runs the selected mode
 *   (quick / thorough = `tested` / thorough + browser), the menu only picks the mode
 *   (remembered per PR url for the session). Posting to GitHub waits on a Tier-3 approval;
 * - my PR with changes requested → "Address review comments": a `pr-address-comments` task.
 *   ZIBBY fast-forwards the fixes (never force) — right away for `Addressed: all` (Tier-2),
 *   after a Tier-3 approval otherwise;
 * - a PR with failing checks → "Fix CI": a `pr-fix-ci` task. ZIBBY fast-forwards the fix (never force) —
 *   right away for `Fixed: all` on my own PR (Tier-2), after a Tier-3 approval otherwise;
 * - any PR conflicting with / behind its base → "Update branch" split button (todo-11): merge (default) or rebase, GitHub first. Never a fallback;
 *   for a PR in a stack (`stack` has 2+ PRs) it is a plain "Update stack" button instead: a `pr-stack-update` task (gh stack / glab stack);
 * - `ready-to-merge` → hold-to-confirm "Squash and merge" (optionally deleting the head branch).
 * While a ZIBBY run is in flight its running label (linked to the task) replaces the buttons;
 * a failed run keeps the buttons and adds a link to the failed task. Review / Address / Fix CI hide once
 * their latest run succeeded after the PR's last GitHub change (`updatedAt` ≤ `finishedAt`).
 */
export function PrActionButtons({
  pr,
  hideFixCi = false,
  hideAddress = false,
  stack,
}: PrActionButtonsProps) {
  const t = useTranslations("inboxPage.prs.actions");
  const qc = useQueryClient();
  const review = useReviewInboxPrMutation();
  const merge = useMergeProjectPrMutation();
  const rebase = useRebaseInboxPrMutation();
  const updateStack = useUpdateInboxPrStackMutation();
  const [deleteBranch, setDeleteBranch] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [modes, setMode] = useSessionFlags<string>(REVIEW_MODE_STORAGE_KEY);
  const mode = REVIEW_MODES.find((m) => m === modes[pr.url]) ?? "quick";
  const [methods, setMethod] = useSessionFlags<string>(UPDATE_METHOD_STORAGE_KEY);
  const method = UPDATE_METHODS.find((m) => m === methods[pr.url]) ?? "merge";

  if (!hasPrActions(pr)) return null;

  const runLabel = (r: Run) => {
    switch (r.kind) {
      case "review":
        return t(`reviewState.${r.state}`);
      case "rebase":
        return t(`rebaseState.${r.state}`);
      case "address":
        return t(`addressState.${r.state}`);
      case "fix-ci":
        return t(`fixCiState.${r.state}`);
    }
  };

  const target = { projectId: pr.projectId, repo: pr.repo, number: pr.number, title: pr.title };

  const onReview = (level: PrReviewMode) =>
    review.mutate(
      { body: { ...target, level } },
      {
        // The running label already reports the started review once the list refetches.
        onSuccess: () => setMessage(null),
        onError: () => setMessage(t("reviewFailed")),
      },
    );

  const onRebase = (updateMethod: PrUpdateMethod) =>
    rebase.mutate(
      { body: { ...target, method: updateMethod } },
      {
        onSuccess: (res) => {
          if (res.status === 201 && res.body.updated) {
            void qc.invalidateQueries({ queryKey: getInboxPrsQueryKey() });
            setMessage(t("branchUpdated"));
          } else setMessage(null);
        },
        onError: (err) =>
          setMessage(
            "status" in err && err.status === 422
              ? t("rebaseRefused", { reason: err.body.message })
              : t("rebaseFailed"),
          ),
      },
    );

  const onUpdateStack = (numbers: number[]) =>
    updateStack.mutate(
      { body: { ...target, numbers } },
      {
        onSuccess: () => setMessage(t("stackUpdateStarted")),
        onError: (err) =>
          setMessage(
            "status" in err && err.status === 422
              ? t("rebaseRefused", { reason: err.body.message })
              : t("updateStackFailed"),
          ),
      },
    );

  const onMerge = () =>
    merge.mutate(
      {
        params: { id: pr.projectId, number: pr.number },
        body: { method: "squash", deleteBranch },
      },
      {
        onSuccess: (res) => {
          void qc.invalidateQueries({ queryKey: getInboxPrsQueryKey() });
          setMessage(
            res.status === 200 && res.body.note ? t("mergedNote", { note: res.body.note }) : null,
          );
        },
        // A missing operator token shows the notice below instead of a generic failure.
        onError: (err) => setMessage(isOperatorTokenError(err) ? null : t("mergeFailed")),
      },
    );

  const autoMarker = (
    <Typography data-testid={PrActionsTestId.AutoMarker} type="labelSm" variant="tertiary">
      {t("auto")}
    </Typography>
  );
  const running = runsOf(pr).find(inFlight);
  const failed = runsOf(pr).find((r) => r.state === "failed");

  return (
    <Row wrap gap="150">
      {running ? (
        <TextLink
          data-testid={PrActionsTestId.Running}
          href={taskHref(running.taskId)}
          linkComponent={NavLink}
        >
          <Row gap="75">
            <StatusDot pulse size="75" tone="working" />
            <Typography type="label" variant="secondary">
              {runLabel(running)}
            </Typography>
            {running.auto && autoMarker}
          </Row>
        </TextLink>
      ) : (
        <>
          {isReview(pr) && (
            <Container data-testid={PrActionsTestId.Review}>
              <DropDownButton
                disabled={review.isPending}
                intent="primary"
                label={t("reviewMode", { mode: t(`mode.${mode}.label`) })}
                loading={review.isPending}
                menuAriaLabel={t("reviewLevelsAria")}
                menuItems={REVIEW_MODES.map((m) => ({
                  id: m,
                  label: t(`mode.${m}.label`),
                  description: t(`mode.${m}.desc`),
                  checked: m === mode,
                  onSelect: () => setMode(pr.url, m),
                }))}
                onClick={() => onReview(mode)}
                size="sm"
              />
            </Container>
          )}
          {!hideAddress && <PrAddressButton pr={pr} />}
          {!hideFixCi && <PrFixCiButton pr={pr} />}
          {isRebase(pr) && stack && stack.length > 1 && !updateStack.isSuccess && (
            <Button
              data-testid={PrActionsTestId.UpdateStack}
              disabled={updateStack.isPending}
              intent="secondary"
              loading={updateStack.isPending}
              onClick={() => onUpdateStack(stack.map((p) => p.number))}
              size="sm"
            >
              {t("updateStack")}
            </Button>
          )}
          {isRebase(pr) && !(stack && stack.length > 1) && (
            <Container data-testid={PrActionsTestId.Rebase}>
              <DropDownButton
                disabled={rebase.isPending}
                intent="secondary"
                label={t(`updateMethod.${method}.label`)}
                loading={rebase.isPending}
                menuAriaLabel={t("updateMethodsAria")}
                menuItems={UPDATE_METHODS.map((m) => ({
                  id: m,
                  label: t(`updateMethod.${m}.item`),
                  checked: m === method,
                  onSelect: () => setMethod(pr.url, m),
                }))}
                onClick={() => onRebase(method)}
                size="sm"
              />
            </Container>
          )}
          {isMerge(pr) && (
            <>
              <HoldButton
                armedLabel={t("mergeArmed")}
                data-testid={PrActionsTestId.Merge}
                doneLabel={t("mergeDone")}
                label={t("merge")}
                onConfirm={onMerge}
                size="sm"
              />
              <Row gap="75">
                <Checkbox
                  checked={deleteBranch}
                  data-testid={PrActionsTestId.DeleteBranch}
                  label={t("deleteBranch")}
                  onChange={setDeleteBranch}
                  size="sm"
                />
                <Typography type="label">{t("deleteBranch")}</Typography>
              </Row>
              {isOperatorTokenError(merge.error) && <OperatorTokenNotice />}
            </>
          )}
          {failed && (
            <TextLink
              data-testid={PrActionsTestId.Failed}
              href={taskHref(failed.taskId)}
              linkComponent={NavLink}
            >
              <Tag tone="bad">{runLabel(failed)} →</Tag>
              {failed.auto && autoMarker}
            </TextLink>
          )}
        </>
      )}
      {message && (
        <Typography data-testid={PrActionsTestId.Message} type="label" variant="secondary">
          {message}
        </Typography>
      )}
    </Row>
  );
}
