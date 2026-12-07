"use client";

import {
  Button,
  CodeBlock,
  Container,
  FilePreview,
  Markdown,
  MarkdownEditor,
  Stack,
  Typography,
  ZibbyPanelHeader,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { OpenFile } from "../chat/ChatContext";
import { chatFileUrl, fileKind, fileName } from "../files/fileUrl";
import { useSaveChatFileMutation } from "../files/mutations";
import { useChatFileTextQuery } from "../files/queries";

export enum ZibbyFilePanelTestId {
  Root = "zibby-file-panel",
  Image = "zibby-file-panel-image",
  Markdown = "zibby-file-panel-markdown",
  Html = "zibby-file-panel-html",
  Text = "zibby-file-panel-text",
  Other = "zibby-file-panel-other",
  Error = "zibby-file-panel-error",
  OpenRaw = "zibby-file-panel-open-raw",
  Edit = "zibby-file-panel-edit",
  Editor = "zibby-file-panel-editor",
  Save = "zibby-file-panel-save",
  Cancel = "zibby-file-panel-cancel",
  SaveError = "zibby-file-panel-save-error",
  Back = "zibby-file-panel-back",
  ShowFolder = "zibby-file-panel-show-folder",
}

export interface ZibbyFilePanelProps {
  file: OpenFile;
  full: boolean;
  onToggleFull: () => void;
  onClose: () => void;
  /** Inside the folder panel: back to the folder the file was opened from. */
  onBack?: () => void;
  /** "Show in folder": browse the file's folder in the side panel. */
  onShowFolder?: () => void;
}

/** Fetched text of a markdown / text file, rendered as prose or a code block. */
function FileText({
  data,
  isError,
  markdown,
}: {
  data: { text: string; truncated: boolean } | undefined;
  isError: boolean;
  markdown: boolean;
}) {
  const t = useTranslations("zibby.file.panel");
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
export function ZibbyFilePanel({
  file,
  full,
  onToggleFull,
  onClose,
  onBack,
  onShowFolder,
}: ZibbyFilePanelProps) {
  const t = useTranslations("zibby.file.panel");
  const tKind = useTranslations("zibby.panelKind");
  const url = chatFileUrl(file.fileId);
  const name = fileName(file.path);
  const kind = fileKind(file.path);
  const isText = kind === "markdown" || kind === "text";
  const text = useChatFileTextQuery(file.fileId, isText);
  const save = useSaveChatFileMutation(file.fileId);
  const [draft, setDraft] = useState<string | null>(null);
  // A truncated view must not be saved back: it would cut the file.
  const canEdit = isText && !!text.data && !text.data.truncated;

  return (
    <Container data-testid={ZibbyFilePanelTestId.Root} height="100%">
      <Stack fill direction="col" gap="0">
        <ZibbyPanelHeader
          actions={
            <>
              {onBack && (
                <Button
                  data-testid={ZibbyFilePanelTestId.Back}
                  intent="ghost"
                  onClick={onBack}
                  size="sm"
                >
                  {t("backToFolder")}
                </Button>
              )}
              {onShowFolder && !onBack && (
                <Button
                  aria-label={t("showFolder")}
                  data-testid={ZibbyFilePanelTestId.ShowFolder}
                  icon="folder"
                  intent="ghost"
                  onClick={onShowFolder}
                  size="sm"
                  title={t("showFolder")}
                />
              )}
              {draft !== null ? (
                <>
                  <Button
                    data-testid={ZibbyFilePanelTestId.Cancel}
                    disabled={save.isPending}
                    intent="ghost"
                    onClick={() => setDraft(null)}
                    size="sm"
                  >
                    {t("cancel")}
                  </Button>
                  <Button
                    data-testid={ZibbyFilePanelTestId.Save}
                    disabled={save.isPending || draft === text.data?.text}
                    intent="primary"
                    onClick={() => save.mutate(draft, { onSuccess: () => setDraft(null) })}
                    size="sm"
                  >
                    {t("save")}
                  </Button>
                </>
              ) : (
                canEdit && (
                  <Button
                    aria-label={t("edit")}
                    data-testid={ZibbyFilePanelTestId.Edit}
                    icon="edit"
                    intent="ghost"
                    onClick={() => {
                      save.reset();
                      setDraft(text.data?.text ?? "");
                    }}
                    size="sm"
                    title={t("edit")}
                  />
                )
              )}
              <Button
                aria-label={t("openRaw")}
                data-testid={ZibbyFilePanelTestId.OpenRaw}
                icon="link"
                intent="ghost"
                onClick={() => window.open(url, "_blank", "noopener,noreferrer")}
                size="sm"
                title={t("openRaw")}
              />
            </>
          }
          closeLabel={t("close")}
          full={full}
          fullLabel={full ? t("backToChat") : t("full")}
          icon="file"
          kind={tKind("file")}
          meta={<span>{file.path}</span>}
          onClose={onClose}
          onToggleFull={onToggleFull}
          title={file.title ?? name}
        />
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
            ) : isText && draft !== null ? (
              <Stack fill direction="col" gap="75">
                {save.isError && (
                  <Typography
                    data-testid={ZibbyFilePanelTestId.SaveError}
                    size="xs"
                    tone="bad"
                    type="note"
                  >
                    {t("saveFailed")}
                  </Typography>
                )}
                <Container grow data-testid={ZibbyFilePanelTestId.Editor} minHeight="0">
                  <MarkdownEditor
                    fill
                    ariaLabel={t("editorLabel")}
                    onChange={setDraft}
                    value={draft}
                  />
                </Container>
              </Stack>
            ) : isText ? (
              <FileText data={text.data} isError={text.isError} markdown={kind === "markdown"} />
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
