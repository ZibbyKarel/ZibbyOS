"use client";

import type { TaskRunReviewPass } from "@zibby/contracts";
import { Container, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { EntityRunList, prRunTone } from "./EntityRunList";

export enum RunReviewPassesTestId {
  Root = "run-review-passes",
}

export interface RunReviewPassesProps {
  /** Oldest first, as the API serves them. */
  passes: readonly TaskRunReviewPass[];
  onOpen: (runId: string) => void;
}

/** The PR review passes folded into the run that opened the PR. */
export function RunReviewPasses({ passes, onOpen }: RunReviewPassesProps) {
  const t = useTranslations("runs");
  if (passes.length === 0) return null;
  return (
    <Container data-testid={RunReviewPassesTestId.Root} padding={["0", "200", "150", "200"]}>
      <Stack gap="100">
        <Typography type="label">{t("reviewPasses.title")}</Typography>
        <EntityRunList
          onOpen={onOpen}
          rows={passes.map((pass, i) => ({
            id: pass.runId,
            label: `${t("entity.kind.address-comments")} ${i + 1}`,
            stateLabel: pass.state
              ? t(`entity.state.${pass.state}` as never)
              : t(`state.${pass.status}` as never),
            tone: prRunTone(pass.state ?? pass.status),
            startedAt: pass.startedAt,
          }))}
        />
      </Stack>
    </Container>
  );
}
