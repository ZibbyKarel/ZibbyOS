"use client";

import { type FormEvent, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { DownloadAccountStatus } from "@zibby/contracts";
import {
  Button,
  SettingsNote,
  SettingsPanel,
  SettingsRow,
  Stack,
  StatusBadge,
  TextInputField,
  Typography,
} from "@zibby/design-system";
import { ConfirmDeleteDialog } from "../../../components/ConfirmDeleteDialog/ConfirmDeleteDialog";
import { apiErrorStatus } from "../../../state/apiErrorStatus";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { useSettingsReadOnly } from "../../settings/draft/SettingsDraftProvider";
import {
  useRemoveDownloadAccountMutation,
  useSetDownloadAccountMutation,
  useTestDownloadAccountMutation,
} from "../mutations";
import { useDownloadAccountsQuery } from "../queries";

export enum DownloadAccountsPanelTestId {
  State = "download-account-state",
  LastError = "download-account-error",
  Username = "download-account-username",
  Password = "download-account-password",
  Save = "download-account-save",
  Test = "download-account-test",
  Remove = "download-account-remove",
  Problem = "download-account-problem",
}

/** The settings panel (and navigation anchor) of one provider's account. */
export const downloadAccountPanelId = (providerId: string) => `download-account-${providerId}`;

/** Provider accounts, in Settings next to the download limits. Credentials are write-only. */
export function DownloadAccountsPanel() {
  const { data: accounts = [] } = useDownloadAccountsQuery();
  return (
    <>
      {accounts.map((account) => (
        <AccountPanel account={account} key={account.providerId} />
      ))}
    </>
  );
}

const BADGE = {
  none: "off",
  unchecked: "wait",
  "logged-in": "ok",
  "invalid-credentials": "err",
  error: "err",
} as const;

function AccountPanel({ account }: { account: DownloadAccountStatus }) {
  const t = useTranslations("downloads.account");
  const tApprovals = useTranslations("approvals");
  const locale = useLocale();
  const readOnly = useSettingsReadOnly();
  const set = useSetDownloadAccountMutation();
  const test = useTestDownloadAccountMutation();
  const remove = useRemoveDownloadAccountMutation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const { state, providerId, providerName: name } = account;
  const stored = state !== "none";
  const busy = set.isPending || test.isPending || remove.isPending;
  const params = { provider: providerId };

  const failed = (error: unknown) => {
    const status = apiErrorStatus(error);
    setProblem(
      isOperatorTokenError(error)
        ? tApprovals("operatorTokenMissing")
        : status === 422
          ? t("refused")
          : status === 502
            ? t("unreachable")
            : status === 409
              ? t("notPrimary")
              : t("failed"),
    );
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !password) return;
    setProblem(null);
    // The password leaves the form at once, whatever the answer.
    setPassword("");
    set.mutate(
      { params, body: { username: username.trim(), password } },
      {
        onSuccess: () => setUsername(""),
        onError: failed,
        // Forget the call, and with it the variables that hold the password.
        onSettled: () => set.reset(),
      },
    );
  };

  return (
    <SettingsPanel
      badge={
        <StatusBadge data-testid={DownloadAccountsPanelTestId.State} tone={BADGE[state]}>
          {t(`state.${state}`)}
        </StatusBadge>
      }
      description={t("optional", { name })}
      id={downloadAccountPanelId(account.providerId)}
      title={t("title", { name })}
    >
      <SettingsRow hint={t(`resume.${account.resume}`)} label={t("mode")}>
        <Typography type="note">
          {account.mode === "account"
            ? account.accountType
              ? t(`modeAccountType.${account.accountType}`)
              : t("modeAccount")
            : t("modeAnonymous")}
        </Typography>
      </SettingsRow>
      {account.mode === "anonymous" && account.lastError ? (
        <SettingsRow label={t("lastError")}>
          <Typography
            data-testid={DownloadAccountsPanelTestId.LastError}
            role="alert"
            tone="bad"
            type="note"
          >
            {`${t(`error.${account.lastError.reason}`)} (${new Date(
              account.lastError.at,
            ).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })})`}
          </Typography>
        </SettingsRow>
      ) : null}
      {stored && (
        <SettingsRow label={t("stored")}>
          <Button
            data-testid={DownloadAccountsPanelTestId.Test}
            disabled={busy || readOnly}
            intent="ghost"
            loading={test.isPending}
            onClick={() => {
              setProblem(null);
              test.mutate({ params, body: {} }, { onError: failed });
            }}
            size="sm"
          >
            {t("test")}
          </Button>
          <Button
            data-testid={DownloadAccountsPanelTestId.Remove}
            disabled={busy || readOnly}
            intent="ghost"
            onClick={() => setConfirming(true)}
            size="sm"
          >
            {t("remove")}
          </Button>
        </SettingsRow>
      )}
      <SettingsRow stack label={stored ? t("replace") : t("add")}>
        <Stack direction="col" gap="100">
          <form autoComplete="off" onSubmit={save}>
            <Stack direction="col" gap="100">
              <TextInputField
                autoComplete="off"
                data-testid={DownloadAccountsPanelTestId.Username}
                disabled={busy || readOnly}
                label={t("username")}
                onChange={(e) => setUsername(e.target.value)}
                value={username}
              />
              <TextInputField
                autoComplete="new-password"
                data-testid={DownloadAccountsPanelTestId.Password}
                disabled={busy || readOnly}
                label={t("password")}
                onChange={(e) => setPassword(e.target.value)}
                type="password"
                value={password}
              />
              <Stack direction="row">
                <Button
                  data-testid={DownloadAccountsPanelTestId.Save}
                  disabled={busy || readOnly || !username.trim() || !password}
                  intent="primary"
                  loading={set.isPending}
                  size="sm"
                  type="submit"
                >
                  {t("save")}
                </Button>
              </Stack>
            </Stack>
          </form>
          {problem ? (
            <Typography
              data-testid={DownloadAccountsPanelTestId.Problem}
              role="alert"
              tone="bad"
              type="note"
            >
              {problem}
            </Typography>
          ) : null}
        </Stack>
      </SettingsRow>
      <SettingsNote>{t("digest", { name })}</SettingsNote>
      {confirming && (
        <ConfirmDeleteDialog
          body={t("removeBody", { name })}
          cancelLabel={t("cancel")}
          confirmLabel={t("remove")}
          icon="x"
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            setProblem(null);
            remove.mutate({ params }, { onError: failed });
          }}
          title={t("removeTitle", { name })}
        />
      )}
    </SettingsPanel>
  );
}
