"use client";

import {
  Button,
  CodeBlock,
  Container,
  FilePreview,
  Markdown,
  Stack,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import type { OpenFile } from "../chat/ChatContext";
import { chatFileUrl, fileKind, fileName } from "../files/fileUrl";
import { useChatFileTextQuery } from "../files/queries";

export enum ZibbyFilePanelTestId {
  Root = "zibby-file-panel",
  Image = "zibby-file-panel-image",
  Markdown = "zibby-file-panel-markdown",
  Html = "zibby-file-panel-html",
  Text = "zibby-file-panel-text",
  Other = "zibby-file-panel-other",
  Error = "zibby-file-panel-error",
  Close = "zibby-file-panel-close",
  Expand = "zibby-file-panel-expand",
  OpenRaw = "zibby-file-panel-open-raw",
}

export interface ZibbyFilePanelProps {
  file: OpenFile;
  full: boolean;
  onToggleFull: () => void;
  onClose: () => void;
}

/** Fetched text of a markdown / text file, rendered as prose or a code block. */
function FileText({ fileId, markdown }: { fileId: string; markdown: boolean }) {
  const t = useTranslations("zibby.file.panel");
  const { data, isError } = useChatFileTextQuery(fileId);
  if (isError) {
    return (
      <Typography data-testid={ZibbyFilePanelTestId.Error} size="sm" tone="bad" type="note">
        {t("loadFailed")}
      </Typography>
    );
  }
  if (!data) return null;
  return (
    <Stack direction="col" gap="75">
      {data.truncated && (
        <Typography size="xs" type="note" variant="tertiary">
          {t("truncated")}
        </Typography>
      )}
      {markdown ? (
        <Container data-testid={ZibbyFilePanelTestId.Markdown}>
          <Markdown escapeHtml source={data.text} variant="prose" />
        </Container>
      ) : (
        <Container data-testid={ZibbyFilePanelTestId.Text}>
          <CodeBlock maxHeight="none" text={data.text} />
        </Container>
      )}
    </Stack>
  );
}

/**
 * A file the agent showed (`show_file`), in the chat's side slot: typed by extension — an image,
 * markdown prose, a code/text block, HTML in a script-less sandboxed frame, or a plain file row.
 */
export function ZibbyFilePanel({ file, full, onToggleFull, onClose }: ZibbyFilePanelProps) {
  const t = useTranslations("zibby.file.panel");
  const url = chatFileUrl(file.fileId);
  const name = fileName(file.path);
  const kind = fileKind(file.path);

  return (
    <Container data-testid={ZibbyFilePanelTestId.Root} height="100%">
      <Stack fill direction="col" gap="0">
        <Container padding={["75", "100"]}>
          <Stack align="center" direction="row" gap="75">
            <Container grow minW0>
              <Typography truncate size="sm" type="note" weight="semibold">
                {file.title ?? name}
              </Typography>
              <Typography truncate size="xs" type="note" variant="tertiary">
                {file.path}
              </Typography>
            </Container>
            <Button
              aria-label={t("openRaw")}
              data-testid={ZibbyFilePanelTestId.OpenRaw}
              icon="link"
              intent="ghost"
              onClick={() => window.open(url, "_blank", "noopener,noreferrer")}
              size="sm"
              title={t("openRaw")}
            />
            <Button
              aria-label={full ? t("backToChat") : t("full")}
              data-testid={ZibbyFilePanelTestId.Expand}
              icon={full ? "arrow" : "expand"}
              intent="ghost"
              onClick={onToggleFull}
              size="sm"
              title={full ? t("backToChat") : t("full")}
            />
            <Button
              aria-label={t("close")}
              data-testid={ZibbyFilePanelTestId.Close}
              icon="x"
              intent="ghost"
              onClick={onClose}
              size="sm"
              title={t("close")}
            />
          </Stack>
        </Container>
        {kind === "html" ? (
          <Container grow minHeight="0" position="relative">
            {/* Empty sandbox: no scripts, no same-origin — the API also sends `CSP: sandbox`. */}
            <iframe
              data-testid={ZibbyFilePanelTestId.Html}
              height="100%"
              sandbox=""
              src={url}
              title={name}
              width="100%"
            />
          </Container>
        ) : (
          <Container grow minHeight="0" overflow="auto" padding={["50", "100", "100", "100"]}>
            {kind === "image" ? (
              // eslint-disable-next-line @next/next/no-img-element -- a local file from the API, no optimisation wanted
              <img alt={name} data-testid={ZibbyFilePanelTestId.Image} src={url} />
            ) : kind === "markdown" || kind === "text" ? (
              <FileText fileId={file.fileId} markdown={kind === "markdown"} />
            ) : (
              <Container data-testid={ZibbyFilePanelTestId.Other}>
                <FilePreview href={url} name={name} />
              </Container>
            )}
          </Container>
        )}
      </Stack>
    </Container>
  );
}
