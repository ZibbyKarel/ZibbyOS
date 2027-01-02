"use client";

import type { BlockedSubRun } from "@zibby/contracts";
import { Button, Card, Container, Row, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useApprovalsQuery } from "../../approvals";
import { useTaskRunQuery } from "../queries/useTaskRunQuery";
import { approvalForRun } from "../run";
import { pickRunBanner } from "../runBanner";
import { buildStageRail, deriveRunMode } from "../runDetailModel";
import { useRunActions } from "../useRunActions";
import { useRunArtifacts } from "../useRunArtifacts";
import { useWorkflowsQuery } from "../../workflows";
import type { RunView } from "../run";
import { RunComposer } from "./RunComposer";
import {
  LimitPausedPanel,
  RunApprovalBanner,
  RunParkedBanner,
  RunQuestionBanner,
} from "./RunFeedBanners";

export enum RunBlockedByTestId {
  Root = "run-blocked-by",
  /** Suffixed with the sub-run id. */
  Block = "run-blocked-by-block",
  Continue = "run-blocked-by-continue",
  Open = "run-blocked-by-open",
}

export interface RunBlockedByProps {
  blockedBy: BlockedSubRun[];
  /** Opens the approval's detail sheet from its card. */
  onOpenApproval?: (approvalId: string) => void;
}

/** One block per parked sub-run, with the controls its own page would offer. */
export function RunBlockedBy({ blockedBy, onOpenApproval }: RunBlockedByProps) {
  return (
    <Container data-testid={RunBlockedByTestId.Root} padding={["0", "300", "150", "300"]}>
      <Stack gap="150">
        {blockedBy.map((b) => (
          <BlockedSubRunBlock blocked={b} key={b.runId} onOpenApproval={onOpenApproval} />
        ))}
      </Stack>
    </Container>
  );
}

function BlockedSubRunBlock({
  blocked,
  onOpenApproval,
}: {
  blocked: BlockedSubRun;
  onOpenApproval?: (approvalId: string) => void;
}) {
  const t = useTranslations("runs.detail.blockedBy");
  const router = useRouter();
  const { data: run } = useTaskRunQuery(blocked.runId);

  return (
    <Card data-testid={`${RunBlockedByTestId.Block}-${blocked.runId}`} radius="lg">
      <Container padding={["150", "200"]}>
        <Stack gap="100">
          <Row wrap align="center" gap="100" justify="between">
            <Typography as="span" type="labelSm" variant="primary">
              {t("title", { name: blocked.name, phase: blocked.phaseId ?? "—" })}
            </Typography>
            <Button
              data-testid={RunBlockedByTestId.Open}
              intent="ghost"
              onClick={() => router.push(`/activity/runs/${blocked.runId}`)}
              size="sm"
            >
              {t("open")}
            </Button>
          </Row>
          {run && <SubRunControls onOpenApproval={onOpenApproval} run={run} />}
        </Stack>
      </Container>
    </Card>
  );
}

/**
 * The sub-run's own banner and inputs, acting on the sub-run. No "run again from scratch": a
 * sub-run has no task to rebuild from, and a new run would not re-attach to its parent.
 */
function SubRunControls({
  run,
  onOpenApproval,
}: {
  run: RunView;
  onOpenApproval?: (approvalId: string) => void;
}) {
  const t = useTranslations("runs.detail.blockedBy");
  const tActions = useTranslations("runs.detail.action");
  const router = useRouter();
  const { data: queue = [] } = useApprovalsQuery();
  const approval = approvalForRun(queue, run);
  const mode = deriveRunMode(run, approval);
  const actions = useRunActions(
    (id) => router.push(`/activity/runs/${id}`),
    () => router.push("/activity/runs"),
  );
  const { data: workflows } = useWorkflowsQuery();
  const output = useRunArtifacts(run).find((a) => a.kind !== "pr");
  const [reviseOpen, setReviseOpen] = useState(false);
  const [now] = useState(Date.now);
  const phaseIds = workflows
    ?.find((w) => w.id === run.owner)
    ?.phases.map((p) => p.id)
    .filter((id): id is string => !!id);
  const stage = buildStageRail(run, mode, phaseIds, now).find(
    (r) => r.phaseId === run.parked?.phaseId,
  );
  const banner = pickRunBanner(mode, !!approval);

  return (
    <Stack gap="100">
      {banner === "approval" && approval && (
        <RunApprovalBanner
          approval={approval}
          diffstat={run.diffstat}
          onOpenDetail={onOpenApproval && (() => onOpenApproval(approval.id))}
          onToggleRevise={() => setReviseOpen((o) => !o)}
          output={output}
          reviseOpen={reviseOpen}
        />
      )}
      {banner === "question" && approval && (
        <RunQuestionBanner
          agentName={approval.skill}
          approvalId={approval.id}
          question={approval.summary ?? approval.text ?? approval.detail}
        />
      )}
      {banner === "parked" && (
        <>
          <RunParkedBanner
            onSkip={run.parked ? () => actions.skipParked(run) : undefined}
            run={run}
            skipping={actions.skipping}
            stage={stage}
          />
          <RunComposer
            crew={[]}
            mode={mode}
            onSent={() => {}}
            resume={actions.resume}
            resuming={actions.resuming}
            run={run}
          />
        </>
      )}
      {banner === "limit" && <LimitPausedPanel run={run} />}
      {!banner && (mode === "approval" || mode === "question" || mode === "paused") && (
        <Typography type="bodySm" variant="secondary">
          {t(mode === "paused" ? "paused" : "decision")}
        </Typography>
      )}
      {(mode === "parked" || mode === "paused") && (
        <Row justify="end">
          <Button
            data-testid={RunBlockedByTestId.Continue}
            disabled={actions.resuming}
            intent="primary"
            onClick={() => actions.resume(run, { mode: "continue" })}
            size="sm"
          >
            {tActions("resume")}
          </Button>
        </Row>
      )}
    </Stack>
  );
}
