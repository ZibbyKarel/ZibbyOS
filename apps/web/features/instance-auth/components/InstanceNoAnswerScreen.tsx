"use client";

import { useTranslations } from "next-intl";
import { Button, Container, Panel, Stack, Typography } from "@zibby/design-system";
import { useDesktopBridge, useSwitchInstanceMutation } from "../../remote";

export enum InstanceNoAnswerScreenTestId {
  Root = "instance-no-answer",
  Back = "instance-no-answer-back",
}

/**
 * The instance-session probe got no answer in time (a remote Mac asleep, a dropped tailnet). In
 * remote mode it offers the way back to this computer, which needs nothing from the remote.
 */
export function InstanceNoAnswerScreen() {
  const t = useTranslations("instanceAuth");
  const tRemote = useTranslations("remote");
  const { target, instances } = useDesktopBridge();
  const remoteTarget = target?.mode === "remote" && instances ? target : null;
  const switchInstance = useSwitchInstanceMutation();

  return (
    <Container
      data-testid={InstanceNoAnswerScreenTestId.Root}
      height="100dvh"
      overflowY="auto"
      padding="400"
    >
      <Stack fill align="center" justify="center">
        <Container maxWidth="28rem" width="100%">
          <Panel padding="400">
            <Stack gap="200">
              <Typography as="h1" type="h2">
                {t("noAnswerTitle")}
              </Typography>
              <Typography role="alert" type="body" variant="secondary">
                {remoteTarget
                  ? t("remoteNoAnswer", { name: remoteTarget.name ?? remoteTarget.apiUrl })
                  : t("noAnswer")}
              </Typography>
              {remoteTarget && (
                <Button
                  data-testid={InstanceNoAnswerScreenTestId.Back}
                  disabled={switchInstance.isPending}
                  intent="primary"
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
