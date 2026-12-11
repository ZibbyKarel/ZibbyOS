"use client";

import {
  Button,
  Card,
  CodeBlock,
  Container,
  Copyable,
  EmptyState,
  IconTile,
  Markdown,
  Panel,
  Row,
  SegmentedControl,
  SourceEditor,
  Stack,
  type SubNavLinkComponent,
  Typography,
} from "@zibby/design-system";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useState } from "react";
import { PageBreadcrumb } from "../../../components/layout/PageBreadcrumb";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { isRemoteMode } from "../../../state/desktopTarget";
import { useOpenTaskRunFolderMutation } from "../mutations";
import { useRunArtifactQuery } from "../queries/useRunArtifactQuery";
import { useTaskRunQuery } from "../queries/useTaskRunQuery";
import { isMarkdownFilename, runTitle } from "../run";
import { parseRunSummary } from "../runSummary";

export enum RunOutputScreenTestId {
  Head = "run-output-head",
  BackToRun = "run-output-back",
  OpenFolder = "run-output-open-folder",
  Download = "run-output-download",
  ViewSwitch = "run-output-view-switch",
}

export interface RunOutputScreenProps {
  runId: string;
}

/**
 * `/activity/runs/[runId]/output` — a run's produced output on its own page, the
 * target of the task detail's "open output" (opened in a new window): a workflow's
 * `file` artifact, or an agent's `file` output (its outcome summary — the exact
 * content the sink wrote). PRs and vault notes open at their own home instead.
 * Context bar (breadcrumb + Back to run / Copy / Open folder), then the output in one frame:
 * Markdown as a document, anything else as code.
 */
export function RunOutputScreen({ runId }: RunOutputScreenProps) {
  const t = useTranslations("runs");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const openFolder = useOpenTaskRunFolderMutation();
  const { data: run, isPending, isError, refetch } = useTaskRunQuery(runId);
  const artifactName = run?.kind === "workflow" ? run.outputArtifactName : undefined;
  const artifact = useRunArtifactQuery(runId, artifactName ?? "", !!artifactName);

  // An agent run's output is its engine-written summary.md (the outcome line is only an excerpt).
  const isAgent = run?.kind === "agent";
  const summaryFile = useRunArtifactQuery(runId, "summary.md", isAgent);
  // Markdown reads as a document; "source" shows the raw text with line numbers.
  const [view, setView] = useState<"preview" | "source">("preview");

  if (isPending || (artifactName && artifact.isPending) || (isAgent && summaryFile.isLoading)) {
    return (
      <Container padding={["250", "350"]}>
        <QueryLoading />
      </Container>
    );
  }

  if (isError || !run) {
    return (
      <Container padding={["250", "350"]}>
        <QueryError onRetry={() => void refetch()} />
      </Container>
    );
  }

  const summaryBody = summaryFile.data?.content
    ? parseRunSummary(summaryFile.data.content).body
    : undefined;
  const content = artifactName ? artifact.data?.content : (summaryBody ?? run.taskOutcomeSummary);
  const markdown = !!summaryBody || isMarkdownFilename(artifactName);
  const title = artifactName ?? t("producedOutputTitle");
  const runHref = `/activity/runs/${encodeURIComponent(runId)}`;
  const backToRun = () => router.push(runHref as Route);
  // The run folder lives on the other computer in remote mode.
  const canOpenFolder = run.kind === "workflow" && !isRemoteMode();
  // A client-side save of the content already on the page (no new request).
  const download = (text: string) => {
    const url = URL.createObjectURL(
      new Blob([text], { type: markdown ? "text/markdown" : "text/plain" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = artifactName ?? (markdown ? "summary.md" : "output.txt");
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Container padding={["250", "350"]}>
      <Stack gap="200">
        <PageBreadcrumb
          items={[
            { label: t("outputPage.crumbRuns"), href: "/activity/runs" },
            { label: runTitle(run), href: runHref },
            { label: title },
          ]}
          linkComponent={Link as SubNavLinkComponent}
        />
        <Row wrap align="center" data-testid={RunOutputScreenTestId.Head} gap="150">
          <IconTile glyph={markdown ? "file" : "code"} size="lg" tone="neutral" />
          <Container grow minW0>
            <Stack gap="25">
              <Typography mono={!!artifactName} type="h1">
                {title}
              </Typography>
              <Typography type="label">
                {content && !markdown
                  ? t("outputPage.lines", { n: content.split("\n").length })
                  : runTitle(run)}
              </Typography>
            </Stack>
          </Container>
          <Row wrap gap="75">
            <Button
              data-testid={RunOutputScreenTestId.BackToRun}
              intent="ghost"
              onClick={backToRun}
              size="sm"
            >
              {t("outputPage.backToRun")}
            </Button>
            {content && (
              <Copyable
                copiedLabel={tCommon("copied")}
                copyFailedLabel={tCommon("copyFailed")}
                copyLabel={t("outputPage.copy")}
                reveal="always"
                text={content}
              >
                {/* ponytail: empty child = icon-only copy button; a DS `iconOnly` prop if this spreads */}
                <></>
              </Copyable>
            )}
            {content && (
              <Button
                data-testid={RunOutputScreenTestId.Download}
                intent="ghost"
                onClick={() => download(content)}
                size="sm"
              >
                {t("outputPage.download")}
              </Button>
            )}
            {canOpenFolder && (
              <Button
                data-testid={RunOutputScreenTestId.OpenFolder}
                intent="secondary"
                onClick={() =>
                  openFolder.mutate({
                    params: { runId },
                    body: artifactName ? { artifact: artifactName } : {},
                  })
                }
                size="sm"
              >
                {t("openFolder")}
              </Button>
            )}
          </Row>
        </Row>
        {!content ? (
          <EmptyState
            action={
              <Button intent="ghost" onClick={backToRun} size="sm">
                {t("outputPage.backToRun")}
              </Button>
            }
            title={t("outputEmpty")}
          />
        ) : markdown ? (
          <Stack gap="100">
            <Container data-testid={RunOutputScreenTestId.ViewSwitch}>
              <SegmentedControl
                ariaLabel={t("outputPage.viewLabel")}
                items={[
                  { value: "preview", label: t("outputPage.preview") },
                  { value: "source", label: t("outputPage.source") },
                ]}
                onChange={(v) => setView(v as "preview" | "source")}
                value={view}
              />
            </Container>
            {view === "source" ? (
              <Card>
                <Container height="70vh">
                  <SourceEditor
                    readOnly
                    ariaLabel={title}
                    onChange={() => undefined}
                    value={content}
                  />
                </Container>
              </Card>
            ) : (
              <Panel padding={["300", "350"]}>
                <Stack align="center">
                  <Container maxWidth="720px" width="100%">
                    <Markdown escapeHtml source={content} />
                  </Container>
                </Stack>
              </Panel>
            )}
          </Stack>
        ) : (
          <CodeBlock maxHeight="none" text={content} />
        )}
      </Stack>
    </Container>
  );
}
