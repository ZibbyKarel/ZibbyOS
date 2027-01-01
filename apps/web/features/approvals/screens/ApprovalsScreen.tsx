"use client";

import { useAgentSymbol } from "../../agents";
import { useDownloadApprovalText } from "../../downloads/hooks/useDownloadApprovalText";
import {
  ApprovalCard,
  Container,
  DataTable,
  type DataTableColumn,
  Stack,
  Tag,
  Typography,
} from "@zibby/design-system";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { usePathname, useRouter } from "next/navigation";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { type DashboardApproval, HIGH_RISK_TYPES, formatWaited, gateTitleKey } from "../approval";
import { useApproveMutation, useRejectMutation } from "../mutations";
import { useApprovalHistoryQuery, useApprovalsQuery } from "../queries";

/** The one empty-cell mark. */
const EMPTY = "—";

/** `/activity/approvals` — the queue (as row-density `ApprovalCard`s) and the
 * decided history, both `DataTable`s. The detail/decision surface itself is
 * the shell-level `?approval=` sheet (`ApprovalSheet`) — a row's "Open" (or a
 * click on history) sets that search param rather than navigating away. */
export function ApprovalsScreen() {
  const t = useTranslations("policy.approvals");
  const symbolOf = useAgentSymbol();
  const router = useRouter();
  const pathname = usePathname();
  const { data: queue, isPending, isError, refetch } = useApprovalsQuery();
  const history = useApprovalHistoryQuery();
  const approve = useApproveMutation();
  const reject = useRejectMutation();

  const downloadText = useDownloadApprovalText([...(queue ?? []), ...(history.data ?? [])]);

  const openSheet = (id: string) => router.push(`${pathname}?approval=${id}` as Route);

  const queueColumns: DataTableColumn<DashboardApproval>[] = [
    {
      key: "row",
      label: t("queueTitle"),
      width: "flex",
      render: (a) => {
        const gateKey = gateTitleKey(a);
        const download = downloadText(a);
        return (
          <ApprovalCard
            agentName={download?.agent ?? a.skill}
            density="row"
            glyph={symbolOf(a.skill).glyph}
            highRisk={a.riskType != null && HIGH_RISK_TYPES.has(a.riskType)}
            meta={download?.kind ?? a.kind}
            // A download batch needs its files and folder chosen: the sheet has that form.
            onApprove={() =>
              a.kind === "download-batch"
                ? openSheet(a.id)
                : approve.mutate({ params: { id: a.id }, body: {} })
            }
            onDeny={() => reject.mutate({ params: { id: a.id }, body: {} })}
            onOpen={() => openSheet(a.id)}
            request={
              download?.request ??
              (gateKey
                ? `${t(`sheet.gate.${gateKey}`)} — ${a.text ?? a.detail}`
                : (a.text ?? a.detail))
            }
            taskRef={a.runId}
            waited={formatWaited(a.requestedAt)}
          />
        );
      },
    },
  ];

  // Phone: who, the decision and the request; kind, department, task and time drop out.
  const historyColumns: DataTableColumn<DashboardApproval>[] = [
    {
      key: "id",
      label: t("columns.id"),
      width: "sm",
      // Human label first (the asking agent); the short id stays as mono secondary text.
      render: (a) => (
        <Stack gap="0">
          <Typography type="body">{downloadText(a)?.agent ?? a.skill ?? EMPTY}</Typography>
          <Typography mono title={a.id} type="micro" variant="tertiary">
            {a.id.slice(-6)}
          </Typography>
        </Stack>
      ),
    },
    {
      key: "decision",
      label: t("columns.decision"),
      width: "sm",
      render: (a) => (
        <Tag tone={a.status === "rejected" ? "bad" : a.status === "revised" ? "warn" : "ok"}>
          {t(`decision.${a.status === "pending" ? "approved" : a.status}`)}
        </Tag>
      ),
    },
    {
      key: "kind",
      hideOnPhone: true,
      label: t("columns.kind"),
      width: "sm",
      render: (a) => (t.has(`kindName.${a.kind}`) ? t(`kindName.${a.kind}`) : a.kind),
    },
    {
      key: "request",
      label: t("columns.request"),
      width: "flex",
      // A roadmap plan or a chat change holds whole documents: the row names it, the sheet shows it.
      render: (a) =>
        downloadText(a)?.request ??
        (a.kind === "roadmap-plan" || a.kind === "self-api-edit"
          ? a.detail.split("\n")[0]
          : (a.text ?? a.detail)),
    },
    {
      key: "department",
      hideOnPhone: true,
      label: t("columns.department"),
      width: "sm",
      render: (a) => a.department ?? EMPTY,
    },
    {
      key: "task",
      label: t("columns.task"),
      width: "md",
      hideOnPhone: true,
      render: (a) => a.runId,
    },
    {
      key: "when",
      hideOnPhone: true,
      label: t("columns.when"),
      width: "sm",
      render: (a) => (a.decidedAt ? formatWaited(a.decidedAt) : EMPTY),
    },
  ];

  return (
    <Container padding={["300", "350"]}>
      <Stack gap="200">
        <Typography type="h1">{t("queueTitle")}</Typography>

        {isPending ? (
          <QueryLoading />
        ) : isError ? (
          <QueryError onRetry={() => void refetch()} />
        ) : (
          <DataTable
            columns={queueColumns}
            empty={t("queueEmpty")}
            getRowKey={(a) => a.id}
            rows={queue ?? []}
          />
        )}

        <Typography type="h2">{t("historyTitle")}</Typography>
        <DataTable
          columns={historyColumns}
          empty={EMPTY}
          getRowKey={(a) => a.id}
          loading={history.isPending}
          onRowClick={(a) => openSheet(a.id)}
          rows={history.data ?? []}
        />
      </Stack>
    </Container>
  );
}
