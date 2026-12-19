"use client";

import {
  Button,
  OptionToggle,
  Row,
  Stack,
  TextInputField,
  Typography,
  ZibbyOrb,
  ZibbyStatusLink,
  ZibbyStatusMenu,
} from "@zibby/design-system";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { EngineFamilyMenu } from "../../ai-providers/components/EngineFamilyMenu";
import type { PauseError } from "../hooks/usePauseSwitch";
import { saveOperatorToken } from "../hooks/useHasOperatorToken";
import { PILL_ORB, pillKey, pillTone } from "../autonomy";

export enum ZibbyModePanelTestId {
  Levels = "zibby-mode-panel-levels",
  TokenInput = "zibby-mode-panel-token-input",
  TokenSave = "zibby-mode-panel-token-save",
  ResumeError = "zibby-mode-panel-resume-error",
}

export const AUTONOMY_HREF = "/governance/autonomy";

export interface ZibbyModePanelProps {
  paused: boolean;
  /** Names of the companies/teams that override something; empty = "no exceptions". */
  exceptions: string[];
  /** Put Zibby off duty (pause, tokenless). */
  onPause: () => void;
  /** Lift the autonomy pause (needs the operator token: a 401 comes back as `resumeError: "token"`). */
  onResume: () => void;
  resumeError: PauseError;
  resumePending: boolean;
  /** Called after a link is followed, so the popover/sheet can close. */
  onNavigate: () => void;
  /** Bottom-sheet layout (phone). */
  sheet?: boolean;
}

/** Body of the status popover (desktop) and bottom sheet (phone): status, the on/off duty toggle, links. */
export function ZibbyModePanel({
  paused,
  exceptions,
  onPause,
  onNavigate,
  onResume,
  resumeError,
  resumePending,
  sheet = false,
}: ZibbyModePanelProps) {
  const t = useTranslations("autonomy");
  const router = useRouter();
  const go = (href: string) => {
    router.push(href as Route);
    onNavigate();
  };
  const key = pillKey(paused);
  const [typed, setTyped] = useState("");
  return (
    <ZibbyStatusMenu
      description={t(`pillDesc_${key}`)}
      orb={<ZibbyOrb size={52} state={PILL_ORB[key]} />}
      orbLabel={t(`pill_${key}`)}
      sheet={sheet}
      state=""
      status={pillTone(key)}
      title={t(`pill_${key}`)}
    >
      <Stack gap="25">
        <Row justify="center">
          <OptionToggle
            ariaLabel={t("dutySwitchLabel")}
            intent="primary"
            onChange={(id) => {
              if (resumePending || (id === "on") === !paused) return;
              if (id === "on") onResume();
              else onPause();
            }}
            options={[
              { id: "asleep", label: t("dutyAsleep") },
              { id: "on", label: t("dutyOn") },
            ]}
            size="lg"
            value={paused ? "asleep" : "on"}
          />
        </Row>
        {resumeError && resumeError !== "token" ? (
          <Typography
            data-testid={ZibbyModePanelTestId.ResumeError}
            size="xs"
            tone="bad"
            type="note"
          >
            {t("failed")}
          </Typography>
        ) : null}
        {resumeError === "token" ? (
          <Stack gap="50">
            <Typography
              data-testid={ZibbyModePanelTestId.ResumeError}
              size="xs"
              tone="bad"
              type="note"
            >
              {t("resumeNeedsToken")}
            </Typography>
            <Row align="center" gap="100">
              <TextInputField
                hideLabel
                autoComplete="off"
                data-testid={ZibbyModePanelTestId.TokenInput}
                label={t("operatorToken")}
                onChange={(e) => setTyped(e.target.value)}
                placeholder="zby_op_…"
                type="password"
                value={typed}
              />
              <Button
                data-testid={ZibbyModePanelTestId.TokenSave}
                disabled={typed.trim() === ""}
                intent="primary"
                onClick={() => {
                  saveOperatorToken(typed);
                  setTyped("");
                  onResume();
                }}
                size="sm"
              >
                {t("unlock")}
              </Button>
            </Row>
          </Stack>
        ) : null}
        <ZibbyStatusLink
          data-testid={ZibbyModePanelTestId.Levels}
          hint={
            exceptions.length > 0
              ? t("exceptionsList", { names: exceptions.join(", ") })
              : t("noExceptions")
          }
          icon="shield"
          label={t("levelsLink")}
          onClick={() => go(AUTONOMY_HREF)}
        />
        <EngineFamilyMenu onNavigate={onNavigate} />
      </Stack>
    </ZibbyStatusMenu>
  );
}
