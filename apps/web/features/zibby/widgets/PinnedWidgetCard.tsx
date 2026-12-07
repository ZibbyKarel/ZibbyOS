"use client";

import {
  Container,
  LEGACY_TONE_MAP,
  type StateTone,
  StatusDot,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { RUN_STATE, runStateTone, runTitle } from "../../runs/run";
import { useWorkflowRunQuery } from "../../workflows";
import type { SessionArtifact } from "../sessionArtifacts";
import { ChatApprovalWidgetCard } from "./ChatApprovalWidgetCard";
import { ChatWidgetFrame } from "./ChatWidgetFrame";

export enum PinnedWidgetCardTestId {
  Root = "pinned-widget-card",
  Progress = "pinned-widget-card-progress",
}

export interface PinnedWidgetCardProps {
  artifact: SessionArtifact;
  /** Opens the artifact in the side panel (in place of the session panel). */
  onOpen: () => void;
}

const ICON = {
  canvas: "layout",
  web: "globe",
  browser: "globe",
  file: "file",
  folder: "folder",
  page: "doc",
} as const;

/**
 * One session artifact as a narrow card in the session panel's "Pinned" list (`.wc.nar`): the
 * same `ChatWidgetFrame` as the thread, narrow. An approval keeps its live body (Approve /
 * Reject); a run shows its state; the rest are a header with the "open in panel" chevron.
 */
export function PinnedWidgetCard({ artifact, onOpen }: PinnedWidgetCardProps) {
  const t = useTranslations("zibby.session");
  const openLabel = t("openInPanel");
  switch (artifact.kind) {
    case "approval":
      return (
        <ChatApprovalWidgetCard
          narrow
          onOpen={onOpen}
          openLabel={openLabel}
          widget={artifact.widget}
        />
      );
    case "run":
      return (
        <PinnedRunCard
          onOpen={onOpen}
          openLabel={openLabel}
          runRef={artifact.id}
          title={artifact.title}
        />
      );
    default:
      return (
        <ChatWidgetFrame
          narrow
          emptyText=""
          icon={ICON[artifact.kind]}
          onOpen={onOpen}
          openLabel={openLabel}
          rootTestId={`${PinnedWidgetCardTestId.Root}-${artifact.key}`}
          status="ready"
          title={artifact.kind === "browser" ? t("kind.browser") : artifact.title}
        />
      );
  }
}

/** A run's state as a dot colour (`StateTone`); neutral states read idle. */
export function runTone(status: keyof typeof RUN_STATE): StateTone {
  const legacy = runStateTone(status);
  return legacy ? LEGACY_TONE_MAP[legacy] : "idle";
}

function PinnedRunCard({
  runRef,
  title,
  onOpen,
  openLabel,
}: {
  runRef: string;
  title: string;
  onOpen: () => void;
  openLabel: string;
}) {
  const tRuns = useTranslations("runs");
  const { data: run, isPending, isError } = useWorkflowRunQuery(runRef);
  const stages = run?.stageRuns ?? [];
  const done = stages.filter((s) => s.status === "done").length;
  return (
    <ChatWidgetFrame
      narrow
      chip={
        run ? (
          <Typography as="span" size="xs" type="note" variant="secondary">
            <StatusDot pulse={RUN_STATE[run.status].pulse} size="75" tone={runTone(run.status)} />{" "}
            {tRuns(`state.${run.status}`)}
          </Typography>
        ) : undefined
      }
      emptyText=""
      icon="run"
      onOpen={onOpen}
      openLabel={openLabel}
      rootTestId={`${PinnedWidgetCardTestId.Root}-run:${runRef}`}
      status={isError ? "error" : isPending ? "loading" : "ready"}
      title={run ? runTitle(run) : title}
      tone={run ? runTone(run.status) : undefined}
    >
      {stages.length > 0 ? (
        <Container padding={["75", "125"]}>
          <Typography
            mono
            as="div"
            data-testid={PinnedWidgetCardTestId.Progress}
            size="xs"
            type="note"
            variant="tertiary"
          >
            {run?.currentStage ? `${run.currentStage} · ` : ""}
            {done}/{stages.length}
          </Typography>
        </Container>
      ) : null}
    </ChatWidgetFrame>
  );
}
