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
  RailItem,
  Row,
  SegmentedControl,
  SourceEditor,
  Stack,
  type SubNavLinkComponent,
  ToggleChip,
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
import { useIsPhone } from "../../../hooks/useIsPhone";
import { isRemoteMode } from "../../../state/desktopTarget";
import { fileName } from "../../files/fileUrl";
import { ModelViewer } from "../components/ModelViewer";
import { useOpenTaskRunFolderMutation } from "../mutations";
import { useRunArtifactQuery } from "../queries/useRunArtifactQuery";
import { useTaskRunFilesQuery } from "../queries/useTaskRunFilesQuery";
import { useTaskRunQuery } from "../queries/useTaskRunQuery";
import { isMarkdownFilename, runTitle } from "../run";
import { formatBytes, pickRunOutput, runFileUrl } from "../runFilePreview";
import { parseRunSummary } from "../runSummary";

export enum RunOutputScreenTestId {
  Head = "run-output-head",
  BackToRun = "run-output-back",
  OpenFolder = "run-output-open-folder",
  Download = "run-output-download",
  ViewSwitch = "run-output-view-switch",
  /** The run's file list (desktop side list / phone chip row). */
  Files = "run-output-files",
  /** One file of the list, suffixed with its path. */
  File = "run-output-file",
  Unreadable = "run-output-unreadable",
  Preview = "run-output-preview",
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
  const outputName = run?.kind === "workflow" ? run.outputArtifactName : undefined;
  // Every file the workflow run left in its folder (the listing exists for workflow runs only).
  const isWorkflow = run?.kind === "workflow";
  const listing = useTaskRunFilesQuery(runId, isWorkflow);
  const files = (listing.data?.entries ?? []).filter((e) => e.kind === "file");
  const [selected, setSelected] = useState<string | null>(null);
  const pick = pickRunOutput(selected, files, outputName);
  const isDefault = pick.kind === "default";
  // The text shown: the run's own output file by default, or the picked file's bare name.
  const artifactName = isDefault ? outputName : pick.kind === "artifact" ? pick.name : undefined;
  const artifact = useRunArtifactQuery(runId, artifactName ?? "", !!artifactName);
  const isPhone = useIsPhone();

  // An agent run's output is its engine-written summary.md (the outcome line is only an excerpt).
  const isAgent = run?.kind === "agent";
  const summaryFile = useRunArtifactQuery(runId, "summary.md", isAgent);
  // Markdown reads as a document; "source" shows the raw text with line numbers.
  const [view, setView] = useState<"preview" | "source">("preview");

  if (
    isPending ||
    (isDefault && artifactName && artifact.isPending) ||
    (isAgent && summaryFile.isLoading)
  ) {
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

  const summaryBody =
    isDefault && summaryFile.data?.content
      ? parseRunSummary(summaryFile.data.content).body
      : undefined;
  const content = artifactName
    ? artifact.data?.content
    : isDefault
      ? (summaryBody ?? run.taskOutcomeSummary)
      : undefined;
  const markdown = !!summaryBody || isMarkdownFilename(artifactName);
  const pickedPath = pick.kind === "preview" || pick.kind === "unreadable" ? pick.path : undefined;
  const title = pickedPath ? fileName(pickedPath) : (artifactName ?? t("producedOutputTitle"));
  // The picked text file is loading, or no route serves it.
  const pickLoading = pick.kind === "artifact" && artifact.isPending;
  const unreadable = pick.kind === "unreadable" || (pick.kind === "artifact" && artifact.isError);
  const runHref = `/activity/runs/${encodeURIComponent(runId)}`;
  const backToRun = () => router.push(runHref as Route);
  // The run folder lives on the other computer in remote mode.
  const canOpenFolder = run.kind === "workflow" && !isRemoteMode();
  // `download` only works same-origin; a cross-origin API file opens in a new tab instead.
  const save = (href: string, name: string) => {
    const a = document.createElement("a");
    a.href = href;
    a.download = name;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.click();
  };
  // A client-side save of the content already on the page (no new request).
  const download = (text: string) => {
    const url = URL.createObjectURL(
      new Blob([text], { type: markdown ? "text/markdown" : "text/plain" }),
    );
    save(url, artifactName ?? (markdown ? "summary.md" : "output.txt"));
    URL.revokeObjectURL(url);
  };
  // Highlighted row: the pick, or by default the run's own output file.
  const activePath =
    selected ?? files.find((f) => fileName(f.path) === outputName && !!outputName)?.path;
  const showFiles = isWorkflow && files.length > 0;

  const truncatedNote = listing.data?.truncated ? (
    <Typography type="labelSm" variant="tertiary">
      {t("outputPage.filesTruncated")}
    </Typography>
  ) : null;
  // ponytail: both lists are height-capped and scroll — a book run can leave hundreds of page
  // images; a search/filter over the list if that ever gets in the way.
  const fileList = showFiles ? (
    isPhone ? (
      <Stack gap="50">
        <Container maxHeight="120px" overflow="auto">
          <Row wrap data-testid={RunOutputScreenTestId.Files} gap="50">
            {files.map((f) => (
              <ToggleChip
                data-testid={`${RunOutputScreenTestId.File}-${f.path}`}
                key={f.path}
                onClick={() => setSelected(f.path)}
                pressed={f.path === activePath}
                tone="quiet"
              >
                {fileName(f.path)}
              </ToggleChip>
            ))}
          </Row>
        </Container>
        {truncatedNote}
      </Stack>
    ) : (
      <Container maxHeight="75vh" overflow="auto" shrink={false} width="280px">
        <Stack data-testid={RunOutputScreenTestId.Files} gap="25">
          <Typography type="labelSm" variant="tertiary">
            {t("outputPage.files")}
          </Typography>
          {files.map((f) => (
            <RailItem
              aside={
                <Typography mono type="labelSm" variant="tertiary">
                  {formatBytes(f.size)}
                </Typography>
              }
              data-testid={`${RunOutputScreenTestId.File}-${f.path}`}
              key={f.path}
              meta={f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : undefined}
              onClick={() => setSelected(f.path)}
              selected={f.path === activePath}
              title={fileName(f.path)}
            />
          ))}
          {truncatedNote}
        </Stack>
      </Container>
    )
  ) : null;

  const body = pickLoading ? (
    <QueryLoading />
  ) : pick.kind === "preview" ? (
    <Container data-testid={RunOutputScreenTestId.Preview}>
      {pick.preview === "image" ? (
        // eslint-disable-next-line @next/next/no-img-element -- a local file from the API, no optimisation wanted
        <img alt={title} src={runFileUrl(runId, pick.path)} width="100%" />
      ) : pick.preview === "pdf" ? (
        <Container height="70vh" width="100%">
          <iframe height="100%" src={runFileUrl(runId, pick.path)} title={title} width="100%" />
        </Container>
      ) : (
        <ModelViewer
          format={pick.path.toLowerCase().endsWith(".3mf") ? "3mf" : "stl"}
          url={runFileUrl(runId, pick.path)}
        />
      )}
    </Container>
  ) : unreadable ? (
    <Container data-testid={RunOutputScreenTestId.Unreadable}>
      <EmptyState
        action={
          canOpenFolder ? (
            <Button
              intent="ghost"
              onClick={() => openFolder.mutate({ params: { runId }, body: {} })}
              size="sm"
            >
              {t("openFolder")}
            </Button>
          ) : undefined
        }
        body={t("outputPage.unreadableHint")}
        title={t("outputPage.unreadable")}
      />
    </Container>
  ) : !content ? (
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
            <SourceEditor readOnly ariaLabel={title} onChange={() => undefined} value={content} />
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
  );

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
              <Typography mono={!!artifactName || !!pickedPath} type="h1">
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
            {(content || pick.kind === "preview") && (
              <Button
                data-testid={RunOutputScreenTestId.Download}
                intent="ghost"
                onClick={() =>
                  pick.kind === "preview"
                    ? save(runFileUrl(runId, pick.path), title)
                    : content && download(content)
                }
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
                    // Open the shown file itself only when the artifact route could read it.
                    body: artifactName && !unreadable ? { artifact: artifactName } : {},
                  })
                }
                size="sm"
              >
                {t("openFolder")}
              </Button>
            )}
          </Row>
        </Row>
        {fileList && isPhone && fileList}
        {fileList && !isPhone ? (
          <Row align="start" gap="250">
            {fileList}
            <Container grow minW0>
              {body}
            </Container>
          </Row>
        ) : (
          body
        )}
      </Stack>
    </Container>
  );
}
