"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { GoalCriterion, GoalJournalEntry, GoalJournalKind } from "@zibby/contracts";
import {
  Button,
  EmptyState,
  Markdown,
  Stack,
  StatusBadge,
  TextAreaField,
  Typography,
} from "@zibby/design-system";
import { type GoalStatusTone, formatGoalDateTime } from "../goalView";
import { useAddGoalDirectorNoteMutation, useSetGoalCriterionVerdictMutation } from "../mutations";
import { useGoalDirectorQuery } from "../queries";

export enum GoalDirectorTestId {
  Root = "goal-director",
  Loading = "goal-director-loading",
  Error = "goal-director-error",
  Criterion = "goal-director-criterion",
  CriterionStatus = "goal-director-criterion-status",
  CriterionEvidence = "goal-director-criterion-evidence",
  Pass = "goal-director-criterion-pass",
  Fail = "goal-director-criterion-fail",
  CriteriaEmpty = "goal-director-criteria-empty",
  Ledger = "goal-director-ledger",
  LedgerEmpty = "goal-director-ledger-empty",
  Journal = "goal-director-journal",
  JournalEntry = "goal-director-journal-entry",
  JournalKind = "goal-director-journal-kind",
  JournalEmpty = "goal-director-journal-empty",
  Session = "goal-director-session",
  NoteInput = "goal-director-note-input",
  NoteSend = "goal-director-note-send",
  NoteError = "goal-director-note-error",
}

/** How many journal entries the panel lists (the API returns up to 100, newest first). */
const JOURNAL_SHOWN = 50;

export interface GoalDirectorPanelProps {
  goalId: string;
  /** The instance key (projectId, or "_"). */
  instanceKey: string;
  /** Project name above the panel; omitted for a goal without a project / a single instance. */
  label?: string;
}

function criterionTone(c: GoalCriterion): GoalStatusTone {
  return c.passes ? "ok" : "wait";
}

function journalTone(kind: GoalJournalKind, ok: boolean | undefined): GoalStatusTone {
  if (kind === "park" || ok === false) return "err";
  if (kind === "escalate" || kind === "operator") return "wait";
  if (kind === "verify" || kind === "replan") return "info";
  return "off";
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Stack gap="100">
      <Typography size="caption" type="label" variant="tertiary">
        {title}
      </Typography>
      {children}
    </Stack>
  );
}

function CriterionRow({
  criterion,
  deciding,
  onDecide,
}: {
  criterion: GoalCriterion;
  deciding: boolean;
  onDecide: (passes: boolean) => void;
}) {
  const t = useTranslations("goals.director");
  const id = criterion.id;
  return (
    <Stack data-testid={`${GoalDirectorTestId.Criterion}-${id}`} gap="50">
      <Stack align="center" direction="row" gap="100" justify="between">
        <Typography size="base" type="note">
          {criterion.text}
        </Typography>
        <StatusBadge
          data-testid={`${GoalDirectorTestId.CriterionStatus}-${id}`}
          tone={criterionTone(criterion)}
        >
          {criterion.passes ? t("criteria.passes") : t("criteria.open")}
        </StatusBadge>
      </Stack>
      <Typography size="caption" type="note" variant="tertiary">
        {t(`criteria.kind.${criterion.verify.kind}`)} · {criterion.verify.spec}
      </Typography>
      {criterion.evidence && (
        <Typography
          data-testid={`${GoalDirectorTestId.CriterionEvidence}-${id}`}
          leading="snug"
          size="caption"
          type="note"
          variant="secondary"
        >
          {criterion.evidence}
        </Typography>
      )}
      {criterion.verify.kind === "operator" && (
        <Stack align="center" direction="row" gap="100">
          <Button
            data-testid={`${GoalDirectorTestId.Pass}-${id}`}
            disabled={deciding}
            icon="check"
            onClick={() => onDecide(true)}
            size="sm"
          >
            {t("criteria.markPass")}
          </Button>
          <Button
            data-testid={`${GoalDirectorTestId.Fail}-${id}`}
            disabled={deciding}
            intent="ghost"
            onClick={() => onDecide(false)}
            size="sm"
          >
            {t("criteria.markFail")}
          </Button>
        </Stack>
      )}
    </Stack>
  );
}

function JournalRow({ entry, index }: { entry: GoalJournalEntry; index: number }) {
  const t = useTranslations("goals.director");
  const locale = useLocale();
  return (
    <Stack data-testid={`${GoalDirectorTestId.JournalEntry}-${index}`} gap="25">
      <Stack align="center" direction="row" gap="100">
        <StatusBadge
          data-testid={`${GoalDirectorTestId.JournalKind}-${index}`}
          tone={journalTone(entry.kind, entry.ok)}
        >
          {t(`journal.kind.${entry.kind}`)}
        </StatusBadge>
        <Typography size="caption" type="note" variant="tertiary">
          {t("journal.turn", { n: entry.turn })} · {formatGoalDateTime(entry.ts, locale)}
        </Typography>
      </Stack>
      <Typography leading="snug" size="caption" type="note" variant="secondary">
        {entry.text}
      </Typography>
    </Stack>
  );
}

/**
 * One director instance: criteria (operator ones can be decided here), the ledger, the
 * journal (newest first), session stats and a note box for the Director. The journal is a plain
 * stack of rows: the DS `List` is a navigation list, not a log.
 */
export function GoalDirectorPanel({ goalId, instanceKey, label }: GoalDirectorPanelProps) {
  const t = useTranslations("goals.director");
  const locale = useLocale();
  const query = useGoalDirectorQuery(goalId, instanceKey);
  const verdict = useSetGoalCriterionVerdictMutation();
  const note = useAddGoalDirectorNoteMutation();
  const [text, setText] = useState("");
  const [deciding, setDeciding] = useState<string | null>(null);

  const view = query.data;
  if (!view) {
    return (
      <Typography
        data-testid={query.isError ? GoalDirectorTestId.Error : GoalDirectorTestId.Loading}
        size="caption"
        type="note"
        variant="secondary"
      >
        {query.isError ? t("loadFailed") : t("loading")}
      </Typography>
    );
  }

  const { criteria, ledger, journal, session } = view;
  const decide = (criterionId: string, passes: boolean) => {
    setDeciding(criterionId);
    verdict.mutate(
      { params: { id: goalId, instance: instanceKey, criterionId }, body: { passes } },
      { onSettled: () => setDeciding(null) },
    );
  };
  const send = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    note.mutate(
      { params: { id: goalId, instance: instanceKey }, body: { text: trimmed } },
      { onSuccess: () => setText("") },
    );
  };
  const stats: Array<[string, string]> = [
    [t("session.turn"), String(session.turn)],
    [t("session.stall"), String(session.stall)],
    [t("session.replans"), String(session.replans)],
    [t("session.modelLevel"), String(session.modelLevel)],
    ...(session.nextWakeAt
      ? ([[t("session.nextWake"), formatGoalDateTime(session.nextWakeAt, locale)]] as Array<
          [string, string]
        >)
      : []),
  ];

  return (
    <Stack data-testid={`${GoalDirectorTestId.Root}-${instanceKey}`} gap="250">
      {label && (
        <Typography size="caption" type="label" variant="tertiary">
          {label}
        </Typography>
      )}

      <Section title={t("criteria.title")}>
        {criteria.length === 0 ? (
          <Typography
            data-testid={GoalDirectorTestId.CriteriaEmpty}
            size="caption"
            type="note"
            variant="secondary"
          >
            {t("criteria.empty")}
          </Typography>
        ) : (
          <Stack gap="150">
            {criteria.map((c) => (
              <CriterionRow
                criterion={c}
                deciding={deciding === c.id && verdict.isPending}
                key={c.id}
                onDecide={(passes) => decide(c.id, passes)}
              />
            ))}
          </Stack>
        )}
      </Section>

      <Section title={t("ledger.title")}>
        {ledger.trim() ? (
          <div data-testid={GoalDirectorTestId.Ledger}>
            <Markdown source={ledger} variant="prose" />
          </div>
        ) : (
          <Typography
            data-testid={GoalDirectorTestId.LedgerEmpty}
            size="caption"
            type="note"
            variant="secondary"
          >
            {t("ledger.empty")}
          </Typography>
        )}
      </Section>

      <Section title={t("journal.title")}>
        {journal.length === 0 ? (
          <EmptyState
            body={t("journal.emptyBody")}
            data-testid={GoalDirectorTestId.JournalEmpty}
            icon="file"
            title={t("journal.emptyTitle")}
          />
        ) : (
          <Stack data-testid={GoalDirectorTestId.Journal} gap="150">
            {journal.slice(0, JOURNAL_SHOWN).map((entry, i) => (
              <JournalRow entry={entry} index={i} key={`${entry.ts}-${i}`} />
            ))}
          </Stack>
        )}
      </Section>

      <Section title={t("session.title")}>
        <Stack data-testid={GoalDirectorTestId.Session} gap="50">
          {stats.map(([k, v]) => (
            <Stack align="center" direction="row" gap="100" justify="between" key={k}>
              <Typography size="caption" type="note" variant="tertiary">
                {k}
              </Typography>
              <Typography mono size="caption" type="note">
                {v}
              </Typography>
            </Stack>
          ))}
          {session.lastSummary && (
            <Typography leading="snug" size="caption" type="note" variant="secondary">
              {session.lastSummary}
            </Typography>
          )}
        </Stack>
      </Section>

      <Section title={t("note.title")}>
        <TextAreaField
          hideLabel
          data-testid={GoalDirectorTestId.NoteInput}
          label={t("note.label")}
          onChange={(e) => setText(e.target.value)}
          placeholder={t("note.placeholder")}
          rows={3}
          value={text}
        />
        {note.isError && (
          <Typography
            data-testid={GoalDirectorTestId.NoteError}
            role="alert"
            size="caption"
            tone="bad"
            type="note"
          >
            {t("note.failed")}
          </Typography>
        )}
        <div>
          <Button
            data-testid={GoalDirectorTestId.NoteSend}
            disabled={!text.trim()}
            icon="chat"
            loading={note.isPending}
            onClick={send}
            size="sm"
          >
            {t("note.send")}
          </Button>
        </div>
      </Section>
    </Stack>
  );
}
