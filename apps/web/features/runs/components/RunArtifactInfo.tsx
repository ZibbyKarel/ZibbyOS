"use client";

import { Alert, Button, Container, CopyableText, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import type { RunView } from "../run";
import { runOutputKind } from "./RunOutputView";
import { RunFilePreviews } from "./RunFilePreviews";

export enum RunArtifactInfoTestId {
  Root = "run-artifact-info",
  Path = "run-artifact-path",
  Open = "run-artifact-open",
}

export interface RunArtifactInfoProps {
  run: RunView;
  /** A finished run: the artifact is only announced once it is final. */
  done: boolean;
  /** Opens the run folder (desktop bridge: the API opens it in Finder). Workflow runs only. */
  onOpenFolder?: () => void;
  /** Opens the delivered file in its default app. */
  onOpenFile?: () => void;
}

/**
 * The info message under the Summary: what the run left behind — the delivered file (path +
 * open) or its folder (path + open); the PR is the header's result card. Below it, inline previews
 * of the run folder's images / PDFs / 3D models ({@link RunFilePreviews}).
 */
export function RunArtifactInfo({ run, done, onOpenFolder, onOpenFile }: RunArtifactInfoProps) {
  const t = useTranslations("runs.detail.artifact");
  if (!done) return null;

  let body: { label: string; text: string; copy?: boolean; action?: [string, () => void] } | null =
    null;
  if (run.kind === "workflow" && runOutputKind(run) === "markdown" && run.outputArtifactName) {
    body = {
      label: t("file"),
      text: run.outputFilePath ?? run.outputArtifactName,
      copy: true,
      ...(onOpenFile && { action: [t("openFile"), onOpenFile] as [string, () => void] }),
    };
  } else if (run.kind === "workflow" && run.folderPath) {
    body = {
      label: t("folder"),
      text: run.folderPath,
      copy: true,
      ...(onOpenFolder && { action: [t("openFolder"), onOpenFolder] as [string, () => void] }),
    };
  }
  const previews = run.kind === "workflow" && <RunFilePreviews enabled run={run} />;
  if (!body) return previews || null;

  return (
    <>
      <Alert data-testid={RunArtifactInfoTestId.Root}>
        <Stack wrap align="center" direction="row" gap="100" justify="between">
          <Stack wrap align="center" direction="row" gap="100">
            <Typography as="span" type="labelSm">
              {body.label}
            </Typography>
            <Container data-testid={RunArtifactInfoTestId.Path}>
              {body.copy ? (
                <CopyableText copyLabel={t("copyPath")} text={body.text} />
              ) : (
                <Typography mono as="span" size="xs" type="note">
                  {body.text}
                </Typography>
              )}
            </Container>
          </Stack>
          {body.action && (
            <Button
              data-testid={RunArtifactInfoTestId.Open}
              intent="secondary"
              onClick={body.action[1]}
              size="sm"
            >
              {body.action[0]}
            </Button>
          )}
        </Stack>
      </Alert>
      {previews}
    </>
  );
}
