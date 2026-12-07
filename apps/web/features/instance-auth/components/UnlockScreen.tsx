"use client";

import { type FormEvent, useState } from "react";
import { useTranslations } from "next-intl";
import { Button, Container, Panel, Stack, TextInputField, Typography } from "@zibby/design-system";
import { INSTANCE_TOKEN_HEADER } from "@zibby/contracts";
import { isInstanceTokenError } from "../../../state/instanceAuth";
import { useHealthQuery } from "../../health";
import { useCreateInstanceSessionMutation } from "../mutations";

export enum UnlockScreenTestId {
  Root = "unlock-screen",
  Machine = "unlock-machine",
  Input = "unlock-token-input",
  Submit = "unlock-submit",
  Error = "unlock-error",
}

/** Paste the instance token once to pair this browser (phone, dev browser). */
export function UnlockScreen() {
  const t = useTranslations("instanceAuth");
  const { data: health } = useHealthQuery();
  const unlock = useCreateInstanceSessionMutation();
  const [typed, setTyped] = useState("");
  const token = typed.trim();
  const name = health?.instance?.name;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (token) unlock.mutate({ headers: { [INSTANCE_TOKEN_HEADER]: token } });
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
                {t("description")}
              </Typography>
              {name && (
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
              {unlock.isError && (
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
                disabled={!token || unlock.isPending}
                intent="primary"
                type="submit"
              >
                {t("submit")}
              </Button>
            </Stack>
          </Panel>
        </Container>
      </Stack>
    </Container>
  );
}
