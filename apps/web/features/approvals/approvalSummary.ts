import type { Approval } from "@zibby/contracts";
import { sourceLinkKind } from "./approval";

export type ApprovalSummaryCell =
  | { id: "action"; value: string }
  | { id: "severity"; value: Approval["risk"] }
  | { id: "department"; value: string }
  | { id: "pr"; label: string; url: string }
  | { id: "issue"; label: string; url: string }
  | {
      id: "artifacts";
      runId: string;
      folderPath?: string;
      filePath?: string;
      artifactName?: string;
      /** The latest phase's `produces` artifact. */
      producedName?: string;
    }
  | { id: "run"; runId: string; href: string };

export interface ApprovalSummaryInput {
  approval: Pick<Approval, "kind" | "action" | "risk" | "department" | "sourceUrl" | "runId">;
  task?: { prReview?: { url: string } } | null;
  run?: {
    runId: string;
    prOutput?: { url: string } | null;
    folderPath?: string | null;
    outputFilePath?: string | null;
    outputArtifactName?: string | null;
    /** `latestProduces(...)` of the run. */
    producedName?: string | null;
  } | null;
  /** In-app run page from `approvalOrigin(...).href`; only `/activity/runs/…` yields a cell. */
  runHref?: string;
}

/** `#42` / `ABC-7` from a PR, MR or issue url, else host + path. */
function linkLabel(url: string): string {
  const key = /\/browse\/([A-Z][A-Z0-9]+-\d+)/.exec(url)?.[1];
  if (key) return key;
  const n = /\/(?:pull|issues|merge_requests)\/(\d+)/.exec(url)?.[1];
  if (n) return `#${n}`;
  return url.replace(/^https?:\/\//, "");
}

/** The cells of an approval's summary strip, in display order; absent facts yield no cell. */
export function buildApprovalSummary({
  approval,
  task,
  run,
  runHref,
}: ApprovalSummaryInput): ApprovalSummaryCell[] {
  const cells: ApprovalSummaryCell[] = [
    { id: "action", value: approval.action },
    { id: "severity", value: approval.risk },
  ];
  if (approval.department) cells.push({ id: "department", value: approval.department });

  const kind = approval.sourceUrl ? sourceLinkKind(approval.sourceUrl) : null;
  const prUrl =
    run?.prOutput?.url ??
    (kind === "github-pr" || kind === "gitlab-mr" ? approval.sourceUrl : undefined) ??
    task?.prReview?.url;
  if (prUrl) cells.push({ id: "pr", label: linkLabel(prUrl), url: prUrl });

  if (
    approval.sourceUrl &&
    (kind === "github-issue" || kind === "gitlab-issue" || kind === "jira")
  ) {
    cells.push({ id: "issue", label: linkLabel(approval.sourceUrl), url: approval.sourceUrl });
  }

  // A download batch has its own folder/files UI.
  if (run && approval.kind !== "download-batch" && (run.folderPath || run.outputFilePath)) {
    cells.push({
      id: "artifacts",
      runId: run.runId,
      ...(run.folderPath && { folderPath: run.folderPath }),
      ...(run.outputFilePath && { filePath: run.outputFilePath }),
      ...(run.outputArtifactName && { artifactName: run.outputArtifactName }),
      ...(run.producedName && { producedName: run.producedName }),
    });
  }

  if (runHref?.startsWith("/activity/runs/")) {
    cells.push({ id: "run", runId: approval.runId, href: runHref });
  }
  return cells;
}
