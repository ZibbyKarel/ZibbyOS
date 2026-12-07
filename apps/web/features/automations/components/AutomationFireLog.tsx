"use client";

import type { AutomationFire } from "@zibby/contracts";
import { Stack, type SubNavLinkComponent, TextLink, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { LogModeToggle } from "../../runs/components/LogModeToggle";
import { RunTranscript } from "../../runs/components/RunTranscript";
import { useAutomationFireLogStream } from "../../runs/useRunLogStream";
import { AutomationFiresTestId } from "./AutomationFiresTestId";

export interface AutomationFireLogProps {
  fire: AutomationFire;
}

/**
 * One fire's log (todo-4/5). A run-backed fire (it carries `runRef`) links to its run,
 * which owns the real log; an in-process fire tails its own fire log live, through the
 * same {@link RunTranscript} focus / full filter the run log uses. Mount with `key={fire.id}`.
 */
export function AutomationFireLog({ fire }: AutomationFireLogProps) {
  const t = useTranslations("automations");
  const tRuns = useTranslations("runs");
  const { text, done } = useAutomationFireLogStream(
    fire.automationId,
    fire.runRef ? null : fire.id,
  );
  if (fire.runRef) {
    return (
      <TextLink
        data-testid={AutomationFiresTestId.OpenRun}
        href={`/activity/runs/${encodeURIComponent(fire.runRef)}`}
        linkComponent={Link as SubNavLinkComponent}
      >
        <Typography size="sm" tone="accent" type="note">
          {t("fireOpenRun")}
        </Typography>
      </TextLink>
    );
  }
  return (
    <Stack data-testid={AutomationFiresTestId.Log} gap="100">
      <Stack direction="row" justify="end">
        <LogModeToggle />
      </Stack>
      <RunTranscript
        live={fire.status === "running" && !done}
        maxHeight="md"
        placeholder="…"
        scrollKey={text}
        text={text.replace(/\n$/, "")}
        toggleLabel={tRuns("toggleToolOutput")}
      />
    </Stack>
  );
}
