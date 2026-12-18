"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { MAX_BATCH_ITEMS } from "@zibby/contracts";
import { Button, Stack, TextAreaField, Typography } from "@zibby/design-system";
import { DirectoryPickerField } from "../../web/components/DirectoryPickerField";
import { apiErrorStatus } from "../../../state/apiErrorStatus";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { isFolderRefusal } from "../folderRefusal";
import { useCreateDownloadBatchMutation } from "../mutations";

export enum DownloadLinksFormTestId {
  Links = "download-links",
  Destination = "download-links-destination",
  Submit = "download-links-submit",
  Problem = "download-links-problem",
}

const parseLinks = (text: string) =>
  text
    .split(/\s+/)
    .map((line) => line.trim())
    .filter(Boolean);

/** Paste links, get a proposal. Nothing downloads until it is approved. */
export function DownloadLinksForm() {
  const t = useTranslations("downloads.links");
  const tApprovals = useTranslations("approvals");
  const create = useCreateDownloadBatchMutation();
  const [text, setText] = useState("");
  const [destination, setDestination] = useState("");

  const urls = parseLinks(text);
  const tooMany = urls.length > MAX_BATCH_ITEMS;
  const notLinks = urls.some((url) => !/^https?:\/\/\S+$/i.test(url));
  const problem = tooMany
    ? t("tooMany", { max: MAX_BATCH_ITEMS })
    : notLinks
      ? t("notLinks")
      : create.isError
        ? isOperatorTokenError(create.error)
          ? tApprovals("operatorTokenMissing")
          : apiErrorStatus(create.error) === 422
            ? t(isFolderRefusal(create.error) ? "folderRefused" : "refused")
            : apiErrorStatus(create.error) === 409
              ? t("notPrimary")
              : t("failed")
        : null;

  const submit = () =>
    create.mutate(
      {
        body: {
          urls,
          ...(destination.trim() ? { destination: destination.trim() } : {}),
        },
      },
      { onSuccess: () => setText("") },
    );

  return (
    <Stack direction="col" gap="125">
      <TextAreaField
        data-testid={DownloadLinksFormTestId.Links}
        hint={t("hint", { max: MAX_BATCH_ITEMS })}
        label={t("label")}
        onChange={(e) => {
          setText(e.target.value);
          create.reset?.();
        }}
        rows={4}
        value={text}
      />
      <DirectoryPickerField
        clearable
        data-testid={DownloadLinksFormTestId.Destination}
        hint={t("destinationHint")}
        label={t("destination")}
        onChange={setDestination}
        value={destination}
      />
      {problem ? (
        <Typography
          wrapAnywhere
          data-testid={DownloadLinksFormTestId.Problem}
          role="alert"
          size="sm"
          tone="bad"
          type="note"
        >
          {problem}
        </Typography>
      ) : null}
      <Stack direction="row">
        <Button
          data-testid={DownloadLinksFormTestId.Submit}
          disabled={urls.length === 0 || tooMany || notLinks}
          intent="primary"
          loading={create.isPending}
          onClick={submit}
          size="sm"
        >
          {t("submit")}
        </Button>
      </Stack>
    </Stack>
  );
}
