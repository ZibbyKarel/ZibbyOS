"use client";

import { Container, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";
import { getTaskRunFilesQueryKey } from "../queries";
import { fileName } from "../../files/fileUrl";
import { previewFiles, runAndChildIds, runFileUrl } from "../runFilePreview";
import { ModelViewer } from "./ModelViewer";

export enum RunFilePreviewsTestId {
  Root = "run-file-previews",
  Image = "run-file-preview-image",
  Pdf = "run-file-preview-pdf",
  Model = "run-file-preview-model",
}

export interface RunFilePreviewsProps {
  /** A workflow run — only those have a folder. Its sub-runs' folders are previewed too. */
  run: Parameters<typeof runAndChildIds>[0];
  enabled: boolean;
}

/**
 * Inline previews of what a workflow run (and its child runs, e.g. a `model-3d` generate phase)
 * left in their folders: images as a thumbnail row, PDFs in the browser's own viewer, STL / 3MF as
 * an interactive 3D view. Each folder is read through its own run's listing + file route.
 * Renders nothing without files.
 */
export function RunFilePreviews({ run, enabled }: RunFilePreviewsProps) {
  const t = useTranslations("runs.detail.artifact");
  const ids = runAndChildIds(run);
  const listings = apiClient.taskRuns.listTaskRunFiles.useQueries({
    queries: ids.map((runId) => ({
      queryKey: getTaskRunFilesQueryKey(runId),
      queryData: { params: { runId } },
      enabled,
      select: selectApiResponseBody,
    })),
    combine: (results) =>
      results.map((r, i) => ({ runId: ids[i] ?? "", entries: r.data?.entries ?? [] })),
  });
  const { image, pdf, model } = previewFiles(listings);
  if (!image.length && !pdf.length && !model.length) return null;

  return (
    <Stack data-testid={RunFilePreviewsTestId.Root} gap="100">
      <Typography type="labelSm" variant="tertiary">
        {t("preview")}
      </Typography>
      {image.length > 0 && (
        <Stack wrap direction="row" gap="100">
          {image.map(({ runId, path: p }) => (
            <a
              href={runFileUrl(runId, p)}
              key={`${runId}/${p}`}
              rel="noopener noreferrer"
              target="_blank"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- a local file from the API, no optimisation wanted */}
              <img
                alt={fileName(p)}
                data-testid={RunFilePreviewsTestId.Image}
                height="160"
                src={runFileUrl(runId, p)}
              />
            </a>
          ))}
        </Stack>
      )}
      {pdf.map(({ runId, path: p }) => (
        <Container height="520px" key={`${runId}/${p}`} width="100%">
          <iframe
            data-testid={RunFilePreviewsTestId.Pdf}
            height="100%"
            src={runFileUrl(runId, p)}
            title={fileName(p)}
            width="100%"
          />
        </Container>
      ))}
      {model.map(({ runId, path: p }) => (
        <Container data-testid={RunFilePreviewsTestId.Model} key={`${runId}/${p}`}>
          <ModelViewer
            format={p.toLowerCase().endsWith(".3mf") ? "3mf" : "stl"}
            url={runFileUrl(runId, p)}
          />
        </Container>
      ))}
    </Stack>
  );
}
