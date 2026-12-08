"use client";

import { type FormEvent, useState } from "react";
import { useTranslations } from "next-intl";
import { Button, Container, Panel, Stack, TextInputField, Typography } from "@zibby/design-system";
import { INSTANCE_TOKEN_HEADER } from "@zibby/contracts";
import type { DesktopAddInstanceError } from "../../../state/desktopTarget";
import { isInstanceTokenError } from "../../../state/instanceAuth";
import { useHealthQuery } from "../../health";
import { useAddInstanceMutation, useDesktopBridge, useSwitchInstanceMutation } from "../../remote";
import { useCreateInstanceSessionMutation } from "../mutations";

export enum UnlockScreenTestId {
  Root = "unlock-screen",
  Machine = "unlock-machine",
  Input = "unlock-token-input",
  Submit = "unlock-submit",
  Error = "unlock-error",
  Back = "unlock-back",
}

/** Paste the instance token once to pair this browser (phone, dev browser). */
export function UnlockScreen() {
  const t = useTranslations("instanceAuth");
  const tRemote = useTranslations("remote");
  const { data: health } = useHealthQuery();
  const unlock = useCreateInstanceSessionMutation();
  const [typed, setTyped] = useState("");
  const token = typed.trim();
  const { target, instances } = useDesktopBridge();
  const remoteTarget = target?.mode === "remote" && instances ? target : null;
  const addInstance = useAddInstanceMutation();
  const switchInstance = useSwitchInstanceMutation();
  const name = health?.instance?.name;
  const [addError, setAddError] = useState<DesktopAddInstanceError | "failed" | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    // Remote: the token goes only to Electron main (verified, stored encrypted). The Strict
    // session cookie is useless cross-site, so no session POST.
    if (remoteTarget) {
      setTyped("");
      setAddError(null);
      addInstance.mutate(
        { apiUrl: remoteTarget.apiUrl, token },
        {
          onSuccess: (result) => {
            if (result.ok) window.location.reload();
            else setAddError(result.error);
          },
          onError: () => setAddError("failed"),
          onSettled: () => addInstance.reset(),
        },
      );
      return;
    }
    unlock.mutate({ headers: { [INSTANCE_TOKEN_HEADER]: token } });
  };

  return (
    <Container data-testid={UnlockScreenTestId.Root} height="100dvh" overflowY="auto" padding="400">
      <Stack fill align="center" justify="center">
        <Container maxWidth="28rem" width="100%">
          <Panel padding="400">
            <Stack as="form" gap="200" onSubmit={submit}>
              <Typography as="h1" type="h2">
                {t("title")}
              </Typography>
              <Typography type="body" variant="secondary">
                {remoteTarget
                  ? t("remoteDescription", { name: remoteTarget.name ?? remoteTarget.apiUrl })
                  : t("description")}
              </Typography>
              {name && !remoteTarget && (
                <Typography data-testid={UnlockScreenTestId.Machine} type="note">
                  {t("machine", { name })}
                </Typography>
              )}
              <TextInputField
                autoFocus
                autoComplete="off"
                data-testid={UnlockScreenTestId.Input}
                label={t("label")}
                onChange={(e) => setTyped(e.target.value)}
                type="password"
                value={typed}
              />
              {addError && (
                <Typography
                  data-testid={UnlockScreenTestId.Error}
                  role="alert"
                  tone="bad"
                  type="note"
                >
                  {addError === "failed" ? t("failed") : tRemote(`error.${addError}`)}
                </Typography>
              )}
              {!remoteTarget && unlock.isError && (
                <Typography
                  data-testid={UnlockScreenTestId.Error}
                  role="alert"
                  tone="bad"
                  type="note"
                >
                  {isInstanceTokenError(unlock.error) ? t("invalid") : t("failed")}
                </Typography>
              )}
              <Button
                data-testid={UnlockScreenTestId.Submit}
                disabled={!token || unlock.isPending || addInstance.isPending}
                intent="primary"
                type="submit"
              >
                {t("submit")}
              </Button>
              {remoteTarget && (
                <Button
                  data-testid={UnlockScreenTestId.Back}
                  disabled={switchInstance.isPending}
                  intent="secondary"
                  onClick={() => switchInstance.mutate(null)}
                >
                  {tRemote("back")}
                </Button>
              )}
            </Stack>
          </Panel>
        </Container>
      </Stack>
    </Container>
  );
}
