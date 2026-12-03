import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";
import {
  Card,
  Container,
  Icon,
  Pressable,
  Stack,
  StatusDot,
  Typography,
} from "@zibby/design-system";
import type { TaskTarget } from "@zibby/contracts";
import { useWorkflowRunQuery } from "../../workflows";
import { RunStateBadge } from "../../runs/components/RunStateBadge";
import type { RunView } from "../../runs/run";
import { TargetIdentity } from "./TargetIdentity";
import { chatSelection, useOpenDetail } from "../chatDetail";

export interface ChatRunCardProps {
  /** The dispatched run's id (`ChatToolEvent.runRef`) — the same id the archive
   * screen deep-links with (`/activity/runs/<runRef>`, F8d — `/runs` is deleted). */
  runRef: string;
  /** The routing target the dispatch went to, when known — rendered as the same
   * identity chip `ChatMessage` uses for a flat tool row. */
  target?: TaskTarget;
}

export enum ChatRunCardTestId {
  Root = "chat-run-card",
  Loading = "chat-run-card-loading",
  Header = "chat-run-card-header",
  Open = "chat-run-card-open",
  Link = "chat-run-card-link",
}

/**
 * Compact progress caption for the collapsed header: a workflow shows the phase
 * currently executing plus how many of its recorded stage runs are done. An
 * agent run (no stages) has no progress line — its `RunStateBadge` is the
 * whole story.
 */
function runProgress(run: RunView): string | null {
  if (run.stageRuns && run.stageRuns.length > 0) {
    const done = run.stageRuns.filter((stage) => stage.status === "done").length;
    return run.currentStage
      ? `${run.currentStage} · ${done}/${run.stageRuns.length}`
      : `${done}/${run.stageRuns.length}`;
  }
  return null;
}

/**
 * The inline "living" run card a dispatched tool event upgrades to once its
 * `runRef` is known (Fáze 14.3). Reuses the runs screen's own presentational
 * components and its `useWorkflowRunQuery(runRef)` — one query serves the agent,
 * workflow AND chain shape alike, since they're all the same unified `TaskRun`
 * aggregate (Rozhodnutí 5). Freshness rides the shared `RunEventsProvider`
 * invalidation bus (Fáze 14.4) plus that query's own 1s fallback poll — this
 * component does not read the chat SSE stream at all (Rozhodnutí 6).
 *
 * Always a small card: a state badge, the dispatch target's identity chip, and a
 * compact progress caption. The detail is never inline — clicking the card (or the arrow)
 * opens it in the overlay's side panel like a canvas; where there is no side slot (phone,
 * outside the chat provider) the `/activity/runs/` arrow link navigates instead.
 */
export function ChatRunCard({ runRef, target }: ChatRunCardProps) {
  const t = useTranslations("chat.runCard");
  const tRuns = useTranslations("runs");
  const { data: run } = useWorkflowRunQuery(runRef);
  const openDetail = useOpenDetail(chatSelection("run", runRef));

  const openRunLink = (
    <Link
      aria-label={t("openRunAria")}
      data-testid={ChatRunCardTestId.Link}
      href={`/activity/runs/${runRef}` as Route}
      onClick={(e) => {
        e.stopPropagation();
        openDetail?.(e);
      }}
    >
      <Icon name="arrow" size="sm" tone="accent" />
    </Link>
  );

  if (!run) {
    return (
      <Card background="surface" data-testid={ChatRunCardTestId.Root} radius="lg">
        <Container padding={["100", "150"]}>
          <Stack
            align="center"
            data-testid={ChatRunCardTestId.Loading}
            direction="row"
            gap="75"
            justify="between"
          >
            <Stack align="center" direction="row" gap="75">
              <StatusDot tone="idle" />
              <Typography mono size="xs" type="note" variant="tertiary">
                {t("loading")}
              </Typography>
            </Stack>
            {openRunLink}
          </Stack>
        </Container>
      </Card>
    );
  }

  const progress = runProgress(run);

  const summary = (
    <Stack wrap align="center" direction="row" gap="100">
      <RunStateBadge
        canonTitle={run.status}
        label={tRuns(`state.${run.status}`)}
        status={run.status}
      />
      {target && <TargetIdentity targets={[target]} />}
      {progress && (
        <Typography mono size="xs" type="note" variant="tertiary">
          {progress}
        </Typography>
      )}
    </Stack>
  );

  return (
    <Card background="surface" data-testid={ChatRunCardTestId.Root} radius="lg">
      <Container padding={["100", "150"]}>
        <Stack
          align="center"
          data-testid={ChatRunCardTestId.Header}
          direction="row"
          gap="100"
          justify="between"
        >
          <Stack grow>
            {openDetail ? (
              <Pressable
                aria-label={t("openRunAria")}
                data-testid={ChatRunCardTestId.Open}
                onClick={openDetail}
              >
                {summary}
              </Pressable>
            ) : (
              summary
            )}
          </Stack>
          {openRunLink}
        </Stack>
      </Container>
    </Card>
  );
}
