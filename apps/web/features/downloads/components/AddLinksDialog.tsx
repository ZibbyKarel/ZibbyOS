"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { MAX_CLIPBOARD_LINKS_PER_PASTE, parseMagnet } from "@zibby/contracts";
import { Button, Dialog, Stack, TextAreaField, Typography } from "@zibby/design-system";
import { apiErrorStatus } from "../../../state/apiErrorStatus";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { useAddCollectorLinksMutation } from "../mutations";

export enum AddLinksDialogTestId {
  Links = "download-links",
  Submit = "download-links-submit",
  Problem = "download-links-problem",
}

export interface AddLinksDialogProps {
  open: boolean;
  onClose: () => void;
  /** At least one link reached the collector. */
  onAdded: () => void;
}

const parseLinks = (text: string) =>
  text
    .split(/\s+/)
    .map((line) => line.trim())
    .filter(Boolean);

/** Paste links into the collector; from there they go to the download queue. */
export function AddLinksDialog({ open, onClose, onAdded }: AddLinksDialogProps) {
  const t = useTranslations("downloads.links");
  const tApprovals = useTranslations("approvals");
  const add = useAddCollectorLinksMutation();
  const [text, setText] = useState("");
  const [nothingAdded, setNothingAdded] = useState<"nothingAdded" | "full" | false>(false);

  const urls = parseLinks(text);
  const tooMany = urls.length > MAX_CLIPBOARD_LINKS_PER_PASTE;
  const notLinks = urls.some((url) => !/^https?:\/\/\S+$/i.test(url) && !parseMagnet(url));
  const problem = tooMany
    ? t("tooMany", { max: MAX_CLIPBOARD_LINKS_PER_PASTE })
    : notLinks
      ? t("notLinks")
      : nothingAdded
        ? t(nothingAdded)
        : add.isError
          ? isOperatorTokenError(add.error)
            ? tApprovals("operatorTokenMissing")
            : apiErrorStatus(add.error) === 409
              ? t("notPrimary")
              : t("failed")
          : null;

  const close = () => {
    setText("");
    setNothingAdded(false);
    add.reset?.();
    onClose();
  };
  const submit = () =>
    add.mutate(
      { body: { urls } },
      {
        onSuccess: (res) => {
          if (res.status === 200 && res.body.added > 0) {
            close();
            onAdded();
          } else setNothingAdded(res.status === 200 && res.body.full > 0 ? "full" : "nothingAdded");
        },
      },
    );

  return (
    <Dialog
      actions={
        <Stack direction="row" gap="100">
          <Button intent="ghost" onClick={close}>
            {t("cancel")}
          </Button>
          <Button
            data-testid={AddLinksDialogTestId.Submit}
            disabled={urls.length === 0 || tooMany || notLinks}
            intent="primary"
            loading={add.isPending}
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
        <TextAreaField
          autoFocus
          data-testid={AddLinksDialogTestId.Links}
          hint={t("hint", { max: MAX_CLIPBOARD_LINKS_PER_PASTE })}
          label={t("label")}
          onChange={(e) => {
            setText(e.target.value);
            setNothingAdded(false);
            add.reset?.();
          }}
          rows={6}
          value={text}
        />
        {problem ? (
          <Typography
            wrapAnywhere
            data-testid={AddLinksDialogTestId.Problem}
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
