"use client";

import { type ReactNode, useId, useState } from "react";
import { useTranslations } from "next-intl";
import { Button, Dialog, Stack, TextInputField } from "@zibby/design-system";
import type { DesktopAddInstanceError } from "../../../state/desktopTarget";
import { useAddInstanceMutation } from "../mutations";

export enum AddInstanceDialogTestId {
  Url = "add-instance-url",
  Token = "add-instance-token",
  Submit = "add-instance-submit",
  Form = "add-instance-form",
}

export interface AddInstanceDialogProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Adds a remote instance by API URL + instance token (todo-40). The token lives only in this
 * input: it goes once over the bridge to Electron main (verified and stored encrypted there),
 * the input is cleared on every submit, and the mutation state is reset so it isn't kept.
 */
export function AddInstanceDialog({ open, onClose }: AddInstanceDialogProps): ReactNode {
  const t = useTranslations("remote");
  const tc = useTranslations("common");
  const add = useAddInstanceMutation();
  const [apiUrl, setApiUrl] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState<DesktopAddInstanceError | "failed" | null>(null);
  const formId = useId();
  const canSubmit = Boolean(apiUrl.trim() && token.trim()) && !add.isPending;

  const submit = () => {
    const vars = { apiUrl: apiUrl.trim(), token: token.trim() };
    setToken("");
    setError(null);
    add.mutate(vars, {
      onSuccess: (result) => (result.ok ? onClose() : setError(result.error)),
      onError: () => setError("failed"),
      onSettled: () => add.reset(),
    });
  };

  const message =
    error === null ? undefined : error === "failed" ? tc("mutationError") : t(`error.${error}`);

  return (
    <Dialog
      actions={
        <Button
          data-testid={AddInstanceDialogTestId.Submit}
          disabled={!canSubmit}
          form={formId}
          intent="primary"
          loading={add.isPending}
          type="submit"
        >
          {t("submit")}
        </Button>
      }
      onClose={onClose}
      open={open}
      title={t("addTitle")}
      width="sm"
    >
      <form
        data-testid={AddInstanceDialogTestId.Form}
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) submit();
        }}
      >
        <Stack direction="col" gap="200">
          <TextInputField
            autoFocus
            data-testid={AddInstanceDialogTestId.Url}
            error={error === "token" || error === "storage" ? undefined : message}
            hint={t("urlHint")}
            label={t("urlLabel")}
            onChange={(e) => setApiUrl(e.target.value)}
            type="url"
            value={apiUrl}
          />
          <TextInputField
            autoComplete="off"
            data-testid={AddInstanceDialogTestId.Token}
            error={error === "token" || error === "storage" ? message : undefined}
            hint={t("tokenHint")}
            label={t("tokenLabel")}
            onChange={(e) => setToken(e.target.value)}
            type="password"
            value={token}
          />
        </Stack>
      </form>
    </Dialog>
  );
}
