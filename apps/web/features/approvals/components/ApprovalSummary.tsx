"use client";

import { Button, MetricStrip, type MetricStripItem, Row, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import type { BridgeSelection } from "../../bridge/widgets/registry";
import { selectionFor } from "../../bridge/components/sheets/sheetTypes";
import { useOpenTaskRunFolderMutation } from "../../runs/mutations";
import { isRemoteMode } from "../../../state/desktopTarget";
import type { ApprovalSummaryCell } from "../approvalSummary";

export interface ApprovalSummaryProps {
  cells: ApprovalSummaryCell[];
  /** Inside the bridge: opens a PR in the detail sheet instead of leaving for GitHub. */
  onOpen?: (selection: BridgeSelection) => void;
  /** Overrides the action cell's text (a download batch names its own action). */
  actionLabel?: string;
}

/** An external link in the same voice as the sheet's source link. */
function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} rel="noopener noreferrer" target="_blank">
      <Typography size="sm" tone="accent" type="text">
        {children} ↗
      </Typography>
    </a>
  );
}

const basename = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path;

/** The type-aware strip under the approval header: action, severity and whatever the approval touches. */
export function ApprovalSummary({ cells, onOpen, actionLabel }: ApprovalSummaryProps) {
  const t = useTranslations("policy.approvals.sheet");
  const tApprovals = useTranslations("approvals");
  const router = useRouter();
  const openArtifact = useOpenTaskRunFolderMutation();
  const remote = isRemoteMode();

  const items = cells.flatMap((cell): MetricStripItem[] => {
    switch (cell.id) {
      case "action":
        return [{ id: cell.id, label: t("metric.action"), value: actionLabel ?? cell.value }];
      case "severity":
        return [
          { id: cell.id, label: t("metric.severity"), value: tApprovals(`severity.${cell.value}`) },
        ];
      case "department":
        return [{ id: cell.id, label: t("metric.department"), value: cell.value }];
      case "pr":
        return [
          {
            id: cell.id,
            label: t("metric.pr"),
            value: cell.label,
            action: onOpen ? (
              <Button intent="ghost" onClick={() => onOpen(selectionFor("pr", cell.url))} size="sm">
                {t("metric.openPr")}
              </Button>
            ) : (
              <ExternalLink href={cell.url}>{t("metric.openPr")}</ExternalLink>
            ),
          },
        ];
      case "issue":
        return [
          {
            id: cell.id,
            label: t("metric.issue"),
            value: cell.label,
            action: <ExternalLink href={cell.url}>{t("metric.openIssue")}</ExternalLink>,
          },
        ];
      case "artifacts": {
        // The folder and files live on the other computer in remote mode.
        const open = (artifact?: string) => () =>
          openArtifact.mutate({
            params: { runId: cell.runId },
            body: artifact ? { artifact } : {},
          });
        const folder = !remote && cell.folderPath;
        const file = !remote && cell.filePath && cell.artifactName;
        return [
          {
            id: cell.id,
            label: t("metric.artifacts"),
            value: cell.artifactName ?? basename(cell.folderPath ?? cell.filePath ?? ""),
            action:
              folder || file ? (
                <Row wrap gap="50">
                  {folder && (
                    <Button intent="ghost" onClick={open()} size="sm">
                      {t("metric.openFolder")}
                    </Button>
                  )}
                  {file && (
                    <Button intent="ghost" onClick={open(cell.artifactName)} size="sm">
                      {t("metric.openFile")}
                    </Button>
                  )}
                </Row>
              ) : undefined,
          },
        ];
      }
      case "run":
        return [
          {
            id: cell.id,
            label: t("metric.run"),
            value: cell.runId,
            action: (
              <Button intent="ghost" onClick={() => router.push(cell.href as Route)} size="sm">
                {t("metric.openRun")}
              </Button>
            ),
          },
        ];
    }
  });

  return <MetricStrip items={items} size="compact" />;
}
