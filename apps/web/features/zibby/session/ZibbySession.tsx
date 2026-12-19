"use client";

import type { ChatContextUsage, ChatMessage, ChatToolEvent, Limits } from "@zibby/contracts";
import {
  Button,
  Chip,
  Container,
  Divider,
  LimitBar,
  Row,
  Stack,
  Typography,
  ZibbySessionContext,
  ZibbySessionPanel,
  ZibbySessionSection,
  ZibbySubagentGroup,
  ZibbySubagentRow,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { formatResetIn } from "../../../components/layout/LimitsRings/formatResetIn";
import { useNow } from "../../../hooks/useNow";
import { useLimitsQuery } from "../../limits/queries";
import { type SessionArtifact, sessionSubagents } from "../sessionArtifacts";
import { PinnedWidgetCard } from "../widgets/PinnedWidgetCard";

export enum ZibbySessionTestId {
  Compact = "zibby-session-compact",
  Limits = "zibby-session-limits",
  LimitHit = "zibby-session-limit-hit",
}

/** Over this fill the context footer turns amber and offers "Compact". */
export const CONTEXT_WARN_FILL = 0.8;

/**
 * The newest context fill of the conversation: the last assistant message with `usage`. A
 * `/compact` / `/clear` divider after it means the number is stale — then nothing is shown
 * until the next turn reports again.
 */
export function latestContextUsage(messages: ChatMessage[]): ChatContextUsage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m) continue;
    if (m.divider && m.divider.kind !== "engine-switch") return null;
    if (m.role === "assistant" && m.usage) return m.usage;
  }
  return null;
}

/**
 * The last turn ended on a usage limit (its error line is still the newest message) and the
 * limit is plausibly still active: before its `resetsAt`, or — without one — while the 5h
 * window reads full.
 */
function limitStillHit(messages: ChatMessage[], limits: Limits, now: number): boolean {
  const last = messages.at(-1);
  if (last?.errorKind !== "limit") return false;
  return last.resetsAt ? Date.parse(last.resetsAt) > now : limits.rolling.usedPct >= 100;
}

/** `128000` → `128k` (rounded to whole thousands; small values stay exact). */
export function formatTokens(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

export interface ZibbySessionProps {
  /** The pinned list (already filtered: decided approvals out, web only in the desktop app). */
  artifacts: SessionArtifact[];
  messages: ChatMessage[];
  liveToolEvents: ChatToolEvent[];
  onOpenArtifact: (artifact: SessionArtifact) => void;
  onHide: () => void;
  usage: ChatContextUsage | null;
  /** Runs `/compact`; omitted = no button (the engine does not offer it). */
  onCompact?: () => void;
  compactDisabled?: boolean;
  /** The Claude subagent (call id) whose log the thread shows (highlights its row). */
  activeSubagent?: string | null;
  /** Opens a Claude subagent's log in the thread; omitted = static rows. */
  onSelectSubagent?: (callId: string) => void;
}

/**
 * The session panel ("Relace") content: chat subagents (Claude `Agent`/`Task`, OpenCode
 * `subagent`; runs live in the pinned cards), the pinned narrow cards and the context fill. Honest data only — no
 * per-subagent context, no context categories (nothing reports them).
 */
export function ZibbySession({
  artifacts,
  messages,
  liveToolEvents,
  onOpenArtifact,
  onHide,
  usage,
  onCompact,
  compactDisabled = false,
  activeSubagent = null,
  onSelectSubagent,
}: ZibbySessionProps) {
  const t = useTranslations("zibby.session");
  const calls = sessionSubagents(messages, liveToolEvents);
  const liveCalls = calls.filter((c) => c.status === "started").length;
  const anyLive = liveCalls > 0;
  const now = useNow(anyLive ? 1000 : 60_000);

  const limits = useLimitsQuery().data;

  const fill = usage ? usage.contextTokens / usage.contextWindow : 0;
  const warn = fill > CONTEXT_WARN_FILL;

  const summary = [
    calls.length > 0 ? t("agents", { count: calls.length }) : null,
    artifacts.length > 0 ? t("pinnedCount", { count: artifacts.length }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <ZibbySessionPanel
      footer={
        usage || limits ? (
          <Stack gap="0">
            {limits && (
              <>
                <Divider />
                <Container padding={["150", "200"]}>
                  <SessionLimits
                    hit={limitStillHit(messages, limits, now)}
                    limits={limits}
                    now={now}
                  />
                </Container>
              </>
            )}
            {usage && (
              <ZibbySessionContext
                action={
                  warn && onCompact ? (
                    <Button
                      data-testid={ZibbySessionTestId.Compact}
                      disabled={compactDisabled}
                      intent="secondary"
                      onClick={onCompact}
                      size="sm"
                    >
                      {t("compact")}
                    </Button>
                  ) : undefined
                }
                caption={t("context")}
                detail={t("contextDetail", {
                  window: formatTokens(usage.contextWindow),
                  percent: Math.round(fill * 100),
                })}
                fill={fill}
                label={t("contextLabel")}
                value={formatTokens(usage.contextTokens)}
                warn={warn}
              />
            )}
          </Stack>
        ) : undefined
      }
      hideLabel={t("hide")}
      label={t("label")}
      onHide={onHide}
      summary={summary || undefined}
      title={t("title")}
    >
      {calls.length > 0 && (
        <ZibbySessionSection
          count={anyLive ? t("running", { count: liveCalls }) : t("done", { count: calls.length })}
          defaultCollapsed={!anyLive}
          id="agents"
          // Remount when everything finishes, so the section folds to its one-line summary.
          key={anyLive ? "live" : "idle"}
          label={t("agentsSection")}
        >
          <ZibbySubagentGroup>
            {calls.map((c) => {
              const { callId } = c;
              return (
                <ZibbySubagentRow
                  active={callId !== undefined && callId === activeSubagent}
                  dim={c.status !== "started"}
                  key={c.key}
                  live={c.status === "started"}
                  meta={c.meta}
                  name={c.label}
                  // Only a Claude call has a log to open (OpenCode / old transcripts stay static).
                  onSelect={callId && onSelectSubagent ? () => onSelectSubagent(callId) : undefined}
                  selectLabel={t("openSubagent", { name: c.label })}
                  tone={c.status === "started" ? "working" : c.status === "ok" ? "done" : "error"}
                />
              );
            })}
          </ZibbySubagentGroup>
        </ZibbySessionSection>
      )}
      {artifacts.length > 0 && (
        <ZibbySessionSection
          count={artifacts.length}
          hint={artifacts.length > 1 ? `⌘1–${Math.min(9, artifacts.length)}` : "⌘1"}
          id="pinned"
          label={t("pinnedSection")}
        >
          {artifacts.map((a) => (
            <PinnedWidgetCard artifact={a} key={a.key} onOpen={() => onOpenArtifact(a)} />
          ))}
        </ZibbySessionSection>
      )}
    </ZibbySessionPanel>
  );
}

/**
 * The 5h + weekly usage windows, compact, with the nearest reset; marked stale when aging and
 * flagged "limit reached" while the last turn ended on a usage limit.
 */
function SessionLimits({ limits, now, hit }: { limits: Limits; now: number; hit: boolean }) {
  const t = useTranslations("zibby.session");
  const tl = useTranslations("limits");
  const reset = formatResetIn(limits.rolling.resetsAt, now);
  return (
    <Stack
      align="center"
      aria-label={t("limitsLabel")}
      data-testid={ZibbySessionTestId.Limits}
      gap="50"
    >
      {hit && (
        <Row justify="center">
          <Chip dot data-testid={ZibbySessionTestId.LimitHit} tone="error">
            {t("limitHit")}
          </Chip>
        </Row>
      )}
      <LimitBar label={tl("rollingShort")} max={100} value={limits.rolling.usedPct} />
      <LimitBar label={tl("weeklyShort")} max={100} value={limits.weekly.usedPct} />
      {(reset || limits.stale) && (
        <Typography align="center" type="labelSm" variant="secondary">
          {[
            reset ? t("limitsReset", { time: reset }) : null,
            limits.stale ? t("limitsStale") : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Typography>
      )}
    </Stack>
  );
}
