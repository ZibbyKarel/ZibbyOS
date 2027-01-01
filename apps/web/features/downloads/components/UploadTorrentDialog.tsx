"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { MAX_TORRENT_FILE_BYTES, type TorrentInspection } from "@zibby/contracts";
import {
  Button,
  Checkbox,
  Container,
  Dialog,
  DropZone,
  type FileRejection,
  Stack,
  Typography,
} from "@zibby/design-system";
import { apiErrorMessage } from "../../../state/apiErrorMessage";
import { apiErrorStatus } from "../../../state/apiErrorStatus";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { formatBytes } from "../downloads";
import { useInspectTorrentMutation, useUploadTorrentMutation } from "../mutations";

export enum UploadTorrentDialogTestId {
  Drop = "torrent-drop",
  File = "torrent-file",
  Submit = "torrent-submit",
  Problem = "torrent-problem",
  Size = "torrent-size",
}

export interface UploadTorrentDialogProps {
  open: boolean;
  onClose: () => void;
}

const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    // "data:<type>;base64,<data>"
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

interface Chosen {
  torrent: string;
  inspection: TorrentInspection;
  unchecked: ReadonlySet<number>;
}

/** Upload a `.torrent` file and pick which of its files to download. */
export function UploadTorrentDialog({ open, onClose }: UploadTorrentDialogProps) {
  const t = useTranslations("downloads.torrent");
  const tApprovals = useTranslations("approvals");
  const locale = useLocale();
  const inspect = useInspectTorrentMutation();
  const upload = useUploadTorrentMutation();
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [rejected, setRejected] = useState<"tooBig" | "notTorrent" | null>(null);

  const files = chosen?.inspection.files ?? [];
  const selected = files.filter((f) => !chosen?.unchecked.has(f.index));
  const size = selected.reduce((sum, f) => sum + f.length, 0);
  const error = upload.error ?? inspect.error;
  const problem = rejected
    ? t(rejected, { max: formatBytes(MAX_TORRENT_FILE_BYTES, locale) })
    : chosen && selected.length === 0
      ? t("none")
      : !error
        ? null
        : isOperatorTokenError(error)
          ? tApprovals("operatorTokenMissing")
          : apiErrorStatus(error) === 409
            ? t("conflict")
            : apiErrorStatus(error) === 422
              ? t("invalid", { message: apiErrorMessage(error) ?? "" })
              : t("failed");

  const reset = () => {
    setChosen(null);
    setRejected(null);
    inspect.reset?.();
    upload.reset?.();
  };
  const close = () => {
    reset();
    onClose();
  };
  const drop = async ([file]: File[]) => {
    if (!file) return;
    reset();
    const torrent = await toBase64(file);
    inspect.mutate(
      { body: { torrent } },
      {
        onSuccess: (res) => {
          if (res.status === 200)
            setChosen({ torrent, inspection: res.body, unchecked: new Set() });
        },
      },
    );
  };
  const reject = (rejections: FileRejection[]) => {
    reset();
    const big = rejections.some((r) => r.errors.some((e) => e.code === "file-too-large"));
    setRejected(big ? "tooBig" : "notTorrent");
  };
  const toggle = (index: number, checked: boolean) => {
    upload.reset?.();
    setChosen((current) => {
      if (!current) return current;
      const unchecked = new Set(current.unchecked);
      if (checked) unchecked.delete(index);
      else unchecked.add(index);
      return { ...current, unchecked };
    });
  };
  const submit = () => {
    if (!chosen) return;
    const selectedFiles = selected.length < files.length ? selected.map((f) => f.index) : undefined;
    upload.mutate(
      { body: { torrent: chosen.torrent, ...(selectedFiles && { selectedFiles }) } },
      { onSuccess: close },
    );
  };

  return (
    <Dialog
      actions={
        <Stack direction="row" gap="100">
          <Button intent="ghost" onClick={close}>
            {t("cancel")}
          </Button>
          <Button
            data-testid={UploadTorrentDialogTestId.Submit}
            disabled={selected.length === 0}
            intent="primary"
            loading={upload.isPending}
            onClick={submit}
          >
            {t("submit")}
          </Button>
        </Stack>
      }
      closeLabel={t("cancel")}
      onClose={close}
      open={open}
      title={t("title")}
    >
      <Stack direction="col" gap="125">
        <Stack data-testid={UploadTorrentDialogTestId.Drop} direction="col">
          <DropZone
            accept={{ "application/x-bittorrent": [".torrent"] }}
            activeLabel={t("drop")}
            disabled={inspect.isPending || upload.isPending}
            idleLabel={t("drop")}
            maxSize={MAX_TORRENT_FILE_BYTES}
            multiple={false}
            onDrop={(accepted) => void drop(accepted)}
            onDropRejected={reject}
            rejectedLabel={t("notTorrent")}
          />
        </Stack>
        {chosen ? (
          <>
            <Typography type="h3">{t("files")}</Typography>
            <Container maxHeight="320px" overflow="auto">
              <Stack direction="col" gap="75">
                {files.map((file) => (
                  <Stack align="center" direction="row" gap="100" key={file.index}>
                    <Checkbox
                      checked={!chosen.unchecked.has(file.index)}
                      data-testid={`${UploadTorrentDialogTestId.File}-${file.index}`}
                      label={file.path}
                      onChange={(next) => toggle(file.index, next)}
                      size="sm"
                    />
                    <Typography wrapAnywhere size="sm" type="note">
                      {file.path}
                    </Typography>
                    <Typography size="sm" type="note" variant="tertiary">
                      {formatBytes(file.length, locale)}
                    </Typography>
                  </Stack>
                ))}
              </Stack>
            </Container>
            <Typography data-testid={UploadTorrentDialogTestId.Size} size="sm" type="note">
              {t("size", { count: selected.length, size: formatBytes(size, locale) })}
            </Typography>
          </>
        ) : null}
        {problem ? (
          <Typography
            wrapAnywhere
            data-testid={UploadTorrentDialogTestId.Problem}
            role="alert"
            size="sm"
            tone="bad"
            type="note"
          >
            {problem}
          </Typography>
        ) : null}
      </Stack>
    </Dialog>
  );
}
