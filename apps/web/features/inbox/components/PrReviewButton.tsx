"use client";

import type { InboxPr, PrReviewEvent } from "@zibby/contracts";
import {
  Button,
  Container,
  Dialog,
  DropDownButton,
  Stack,
  TextAreaField,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { type Dispatch, type SetStateAction, useState } from "react";
import { useReplyInboxPrThreadMutation, useSubmitInboxPrReviewMutation } from "../mutations";
import { useInboxPrThreadsQuery } from "../queries";
import type { ThreadDraft } from "./PrThreads";

export enum PrReviewButtonTestId {
  Root = "inbox-pr-manual-review",
  Dialog = "inbox-pr-manual-review-dialog",
  Comment = "inbox-pr-manual-review-comment",
  Submit = "inbox-pr-manual-review-submit",
  Error = "inbox-pr-manual-review-error",
  ResolveError = "inbox-pr-manual-review-resolve-error",
}

const EVENTS: readonly PrReviewEvent[] = ["APPROVE", "REQUEST_CHANGES", "COMMENT"];

export interface PrReviewButtonProps {
  pr: InboxPr;
  /** The PR detail's thread reply drafts; approving also sends the ticked "resolve" ones. */
  drafts: Record<string, ThreadDraft>;
  onDraftsChange: Dispatch<SetStateAction<Record<string, ThreadDraft>>>;
}

/**
 * The operator's own GitHub review on someone else's PR: a split button picks the verdict
 * (approve / request changes / comment), the primary click opens a dialog for the optional
 * (approve) or required (otherwise) comment. Hidden on the operator's own PRs. After an approval
 * lands, every thread with its "resolve" box ticked is resolved (with its pending reply, if any);
 * a failed thread keeps its draft and is reported without undoing the approval.
 */
export function PrReviewButton({ pr, drafts, onDraftsChange }: PrReviewButtonProps) {
  const t = useTranslations("inboxPage.prs.manualReview");
  const submit = useSubmitInboxPrReviewMutation();
  const reply = useReplyInboxPrThreadMutation();
  const { data: threads } = useInboxPrThreadsQuery(pr.projectId, pr.number);
  const [event, setEvent] = useState<PrReviewEvent>("APPROVE");
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [resolveFailed, setResolveFailed] = useState(0);

  if (pr.bucket === "mine") return null;

  const label = t(`event.${event}`);
  const trimmed = text.trim();
  const close = () => {
    setOpen(false);
    setError(null);
  };

  const resolveTicked = async () => {
    // Only this PR's still-open threads: the sheet reuses one drafts state across PRs.
    const open = new Set(threads?.filter((th) => !th.isResolved).map((th) => th.id));
    const ticked = Object.entries(drafts).filter(([id, d]) => d.resolve && open.has(id));
    const results = await Promise.allSettled(
      ticked.map(([threadId, d]) =>
        reply
          .mutateAsync({
            params: { projectId: pr.projectId, number: pr.number, threadId },
            body: { ...(d.body.trim() ? { body: d.body } : {}), resolve: true },
          })
          .then(() =>
            onDraftsChange((all) =>
              Object.fromEntries(Object.entries(all).filter(([id]) => id !== threadId)),
            ),
          ),
      ),
    );
    setResolveFailed(results.filter((r) => r.status === "rejected").length);
  };

  const onSubmit = () => {
    setError(null);
    setResolveFailed(0);
    submit.mutate(
      {
        params: { projectId: pr.projectId, number: pr.number },
        body: { event, body: trimmed || undefined },
      },
      {
        onSuccess: () => {
          if (event === "APPROVE") void resolveTicked();
          close();
          setText("");
          setEvent("APPROVE");
        },
        onError: (err) =>
          setError("status" in err && err.status === 422 ? err.body.message : t("failed")),
      },
    );
  };

  return (
    <Container data-testid={PrReviewButtonTestId.Root}>
      <DropDownButton
        intent="secondary"
        label={label}
        menuAriaLabel={t("menuAria")}
        menuItems={EVENTS.map((e) => ({
          id: e,
          label: t(`event.${e}`),
          checked: e === event,
          onSelect: () => setEvent(e),
        }))}
        onClick={() => setOpen(true)}
        size="sm"
      />
      {resolveFailed > 0 && (
        <Typography
          data-testid={PrReviewButtonTestId.ResolveError}
          role="alert"
          type="label"
          variant="secondary"
        >
          {t("resolveFailed", { n: resolveFailed })}
        </Typography>
      )}
      <Dialog
        actions={
          <>
            <Button intent="secondary" onClick={close} size="sm">
              {t("cancel")}
            </Button>
            <Button
              data-testid={PrReviewButtonTestId.Submit}
              disabled={submit.isPending || (event !== "APPROVE" && !trimmed)}
              intent="primary"
              loading={submit.isPending}
              onClick={onSubmit}
              size="sm"
            >
              {label}
            </Button>
          </>
        }
        onClose={close}
        open={open}
        title={t("dialogTitle", { event: label, number: pr.number })}
      >
        <Stack data-testid={PrReviewButtonTestId.Dialog} gap="100">
          <TextAreaField
            data-testid={PrReviewButtonTestId.Comment}
            hint={event === "APPROVE" ? t("optional") : t("required")}
            label={t("comment")}
            onChange={(e) => setText(e.target.value)}
            rows={5}
            value={text}
          />
          {error && (
            <Typography
              data-testid={PrReviewButtonTestId.Error}
              role="alert"
              type="label"
              variant="secondary"
            >
              {error}
            </Typography>
          )}
        </Stack>
      </Dialog>
    </Container>
  );
}
