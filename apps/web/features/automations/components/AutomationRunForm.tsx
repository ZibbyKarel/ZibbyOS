"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { TRIGGER_PROMPT_MAX } from "@zibby/contracts";
import { Button, Stack, TextAreaField } from "@zibby/design-system";
import { useTriggerAutomationMutation } from "../mutations";

export enum AutomationRunFormTestId {
  Run = "automation-run-form-run",
}

export interface AutomationRunFormProps {
  automationId: string;
  onClose: () => void;
}

/**
 * Body of the new-task sheet in automation mode (`preset.automation`): only the one-off prompt, sent
 * with `POST /api/automations/:id/trigger` so the fire record stays. Closes itself on submit.
 */
export function AutomationRunForm({ automationId, onClose }: AutomationRunFormProps) {
  const t = useTranslations("automations");
  const trigger = useTriggerAutomationMutation();
  const [prompt, setPrompt] = useState("");

  const run = () => {
    const text = prompt.trim();
    trigger.mutate({ params: { id: automationId }, body: text ? { prompt: text } : {} });
    // Fire and close: some targets run inline, and a failure surfaces through the global mutation toast.
    onClose();
  };

  return (
    <Stack gap="150">
      <TextAreaField
        hint={t("runPromptHint")}
        label={t("runPromptLabel")}
        maxLength={TRIGGER_PROMPT_MAX}
        onChange={(e) => setPrompt(e.target.value)}
        placeholder={t("runPromptPlaceholder")}
        rows={10}
        value={prompt}
      />
      <Stack direction="row" gap="100" justify="end">
        <Button intent="ghost" onClick={onClose}>
          {t("cancel")}
        </Button>
        <Button
          data-testid={AutomationRunFormTestId.Run}
          icon="play"
          loading={trigger.isPending}
          onClick={run}
        >
          {t("runNow")}
        </Button>
      </Stack>
    </Stack>
  );
}
