"use client";

import {
  Accordion,
  AccordionItem,
  ChatBubble,
  Container,
  LogStream,
  Markdown,
  Panel,
  Stack,
  TypingDots,
  Typography,
} from "@zibby/design-system";
import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import type { RunView } from "../run";
import { type FocusedFeedItem, focusLiveFeed } from "../liveFocus";
import { agentBody } from "../runDetailModel";
import type { AgentBlock, FeedItem } from "../runDetailModel";
import { useStageRunLogQuery } from "../queries/useStageRunLogQuery";
import { LoopDetailPanel } from "./LoopDetailPanel";

export enum RunLiveFeedTestId {
  Root = "run-live-feed",
  Agent = "run-feed-agent",
  You = "run-feed-you",
  Delivery = "run-feed-delivery",
  Round = "run-feed-round",
  Tools = "run-agent-tools",
  Streaming = "run-agent-streaming",
  /** Focus mode: the collapsed tool calls / gate phases between the agents' text. */
  Hidden = "run-feed-hidden",
}

export interface RunLiveFeedProps {
  run: RunView;
  items: FeedItem[];
  /** Focus mode: tool calls and tool/gate phases fold into "N hidden steps" expanders. */
  focus?: boolean;
}

type Item<K extends FeedItem["kind"]> = Extract<FeedItem, { kind: K }>;

/** Agent text as markdown; each run of tool calls inline, in its own framed mono panel. A live round ends in a streaming cursor. */
function AgentBody({ blocks, live }: { blocks: AgentBlock[]; live: boolean }) {
  const t = useTranslations("runs.detail.feed");
  return (
    <Stack gap="75">
      {blocks.map((b, i) =>
        b.kind === "text" ? (
          <Markdown escapeHtml key={i} source={b.markdown} />
        ) : (
          <Panel data-testid={RunLiveFeedTestId.Tools} key={i} padding={["100", "150"]}>
            <LogStream lines={b.lines} paused={!live} />
          </Panel>
        ),
      )}
      {live && (
        <Container data-testid={RunLiveFeedTestId.Streaming}>
          <TypingDots label={t("streaming")} />
        </Container>
      )}
    </Stack>
  );
}

/** An earlier round: its finished log is fetched only once the section is opened (details mount lazily). */
function PriorRoundLog({
  runId,
  phaseId,
  stageRunId,
  raw,
}: {
  runId: string;
  phaseId: string;
  stageRunId: string;
  raw: boolean;
}) {
  const { data } = useStageRunLogQuery(runId, phaseId, stageRunId);
  const body = agentBody(phaseId, data?.content ?? "", raw);
  return (
    <Container data-testid={RunLiveFeedTestId.Round}>
      <AgentBody {...body} live={false} />
    </Container>
  );
}

function FeedAgent({ item, runId }: { item: Item<"agent">; runId: string }) {
  const t = useTranslations("runs.detail.feed");
  const { rounds } = item;
  const body = <AgentBody blocks={item.blocks} live={item.live} />;
  return (
    <Container data-testid={RunLiveFeedTestId.Agent} maxWidth="760px">
      <Stack gap="75">
        <Typography as="span" type="labelSm">
          {item.who}
        </Typography>
        {rounds.length < 2 ? (
          body
        ) : (
          // key: a new round remounts the accordion so the newest one opens
          <Accordion single key={rounds.length}>
            {rounds.map((r, i) => (
              <AccordionItem
                defaultExpanded={i === rounds.length - 1}
                key={r.n}
                summary={t("round", { n: r.n })}
              >
                {i === rounds.length - 1 ? (
                  <Container data-testid={RunLiveFeedTestId.Round}>{body}</Container>
                ) : (
                  <PriorRoundLog
                    phaseId={item.phaseId}
                    raw={!!item.raw}
                    runId={runId}
                    stageRunId={r.stageRunId}
                  />
                )}
              </AccordionItem>
            ))}
          </Accordion>
        )}
      </Stack>
    </Container>
  );
}

function FeedYou({ item, stageLabel }: { item: Item<"you">; stageLabel?: string }) {
  const t = useTranslations("runs.detail.feed");
  const locale = useLocale();
  const at = new Date(item.at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  const delivery =
    item.delivery === "delivered"
      ? t("delivered", { stage: stageLabel ?? item.deliveredPhaseId ?? "—" })
      : item.delivery === "queued"
        ? t("queued")
        : t("notDelivered");
  return (
    <Stack align="end" data-testid={RunLiveFeedTestId.You} gap="50">
      <Typography as="span" type="labelSm">
        {t("youTo", { to: item.to, t: at })}
      </Typography>
      <Container maxWidth="520px">
        <ChatBubble author="you">{item.text}</ChatBubble>
      </Container>
      <Typography as="span" data-testid={RunLiveFeedTestId.Delivery} type="labelSm">
        {delivery}
      </Typography>
    </Stack>
  );
}

/** Focus mode's fold: the hidden steps behind a collapsed expander, rendered unfiltered when opened. */
function FeedHidden({
  item,
  render,
}: {
  item: Extract<FocusedFeedItem, { kind: "hidden" }>;
  render: (item: FeedItem) => ReactNode;
}) {
  const t = useTranslations("runs.live");
  return (
    <Container data-testid={RunLiveFeedTestId.Hidden} maxWidth="760px">
      <Accordion>
        <AccordionItem summary={t("hiddenSteps", { count: item.count })}>
          <Stack gap="150">{item.items.map(render)}</Stack>
        </AccordionItem>
      </Accordion>
    </Container>
  );
}

/** The LIVE view: the selected stage's log, then my messages with their delivery state. The run's one banner sits above, in `RunDetail`. */
export function RunLiveFeed({ run, items, focus = false }: RunLiveFeedProps) {
  if (run.kind === "loop") return <LoopDetailPanel run={run} />;

  const dividerLabel = new Map(
    items.flatMap((i) => (i.kind === "divider" ? [[i.phaseId, i.label] as const] : [])),
  );

  const renderItem = (item: FeedItem) => {
    switch (item.kind) {
      case "divider":
        return null; // the stage rail already names each phase with its state and time
      case "agent":
        return <FeedAgent item={item} key={`a-${item.phaseId}`} runId={run.runId} />;
      case "you":
        return (
          <FeedYou
            item={item}
            key={`y-${item.id}`}
            stageLabel={item.deliveredPhaseId && dividerLabel.get(item.deliveredPhaseId)}
          />
        );
    }
  };

  const shown: FocusedFeedItem[] = focus ? focusLiveFeed(items) : items;
  return (
    <Stack data-testid={RunLiveFeedTestId.Root} gap="150">
      {shown.map((item) =>
        item.kind === "hidden" ? (
          <FeedHidden item={item} key={item.key} render={renderItem} />
        ) : (
          renderItem(item)
        ),
      )}
    </Stack>
  );
}
