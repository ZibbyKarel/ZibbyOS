"use client";

import type { RoadmapBoardCard, RoadmapItem } from "@zibby/contracts";
import {
  Button,
  Card,
  Chip,
  Container,
  Icon,
  MenuButton,
  type MenuButtonItem,
  Pressable,
  Stack,
  type StateTone,
  StatusDot,
  Tooltip,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import type { CSSProperties } from "react";
import { usePlayRoadmapItemMutation } from "../mutations/usePlayRoadmapItemMutation";
import { useResumeRoadmapItemMutation } from "../mutations/useResumeRoadmapItemMutation";
import { useRestartRoadmapItemMutation } from "../mutations/useRestartRoadmapItemMutation";
import type { BoardColumn } from "../roadmap-board";
import { epicHue, stripMarkdownPreview } from "../roadmap-board";
import { TicketActions } from "./TicketActions";

export enum RoadmapCardTestId {
  Root = "roadmap-card",
  ExternalLink = "roadmap-card-external-link",
  ExternalKey = "roadmap-card-external-key",
  Play = "roadmap-card-play",
  Open = "roadmap-card-open",
  Failed = "roadmap-card-failed",
  External = "roadmap-card-external",
  LinkedPr = "roadmap-card-linked-pr",
  Epic = "roadmap-card-epic",
  Blocker = "roadmap-card-blocker",
  BlockerTooltip = "roadmap-card-blocker-tooltip",
  Dependents = "roadmap-card-dependents",
  Triage = "roadmap-card-triage",
  Resolution = "roadmap-card-resolution",
}

export interface RoadmapCardProps {
  item: RoadmapItem;
  /** This item's readiness column — drives the edge tone (a `failed` item still
   * carries a distinct error dot; see {@link stateToneFor}). */
  column: BoardColumn | RoadmapBoardCard["column"];
  /** The owning project, on the cross-project board. */
  projectName?: string;
  /** The run or needs-you line, already translated. */
  status?: string;
  /**
   * This item's own epic, passed only in all-tasks mode (126c/D2) — renders the
   * epic-attribution line so two identically-named tasks from different epics
   * stay distinguishable. `undefined` in epic-filtered mode, where every card
   * already belongs to the same epic and the line would be redundant.
   */
  epic?: Pick<RoadmapItem, "id" | "name">;
  /** `dependsOn` targets still in the way, in order (see `blockersOf`, `isCleared`). */
  blockers: Pick<RoadmapItem, "id" | "name" | "lifecycle">[];
  /** Every project item that depends on this one (see `dependentsOf`). */
  dependents: Pick<RoadmapItem, "id" | "name" | "lifecycle">[];
  /** Hover-highlighted because it's a blocker/dependent of the currently hovered card. */
  highlighted?: boolean;
  onHoverChange: (hovering: boolean) => void;
  /** Open this card's own detail dialog. */
  onSelect: () => void;
  /** Open another item's detail dialog (a dependency badge was clicked). */
  onSelectDependency: (itemId: string) => void;
}

/** The card's state dot: in progress = working, done = done, to do = idle, UNLESS the item
 * is `failed` — a failed item stays in TO DO (D-004) but must never read as ordinary
 * un-started work, so it gets the error dot regardless of column.
 *
 * A blocked item deliberately gets NO dot colour of its own: the operator's call was
 * that blocking is carried by the badge alone. */
function stateToneFor(column: RoadmapCardProps["column"], item: RoadmapItem): StateTone {
  if (item.lifecycle === "failed") return "error";
  // Closed without being done must not read as done.
  if (item.resolution) return "idle";
  switch (column) {
    case "triage":
      return "blocked";
    case "in-progress":
    case "review":
    case "testing":
      return "working";
    case "done":
      return "done";
    case "needs-you":
      return "blocked";
    case "ready":
    case "todo":
    case "awaiting-merge":
      return "idle";
  }
}

/**
 * The epic-attribution dot (D2), matching the design mock's own task card: a
 * 5px hue dot ahead of the epic's name in mono.
 *
 * This replaces a hued `Chip`, which was a real bug, not just a style choice —
 * `Chip` is `whitespace-nowrap` with no truncation, so an epic named
 * "[Shoptet CLI Greenfield] Phase 1 — Offline mode" measured 280px inside a
 * 188px card and spilled across the column gap onto its neighbour. A dot plus a
 * truncating `Typography` cannot overflow, and is what the design specified in
 * the first place. `Chip` itself is left alone: every other caller passes a
 * short status word, which is what it is for.
 */
function hueDotStyle(hue: string): CSSProperties {
  return { width: 5, height: 5, borderRadius: "50%", background: hue };
}

/**
 * One task card on the roadmap board (125d spec + D-002). Deliberately a plain
 * `Card` (not `as="button"`): the card hosts several INDEPENDENT click targets —
 * the external-key link, the dependency badges, and the name/description area
 * that opens the detail dialog — and nesting a whole-card `<button>` around
 * per-part `<button>`/`<a>` children would be invalid, inaccessible HTML. The
 * name/description area is its own `Pressable` instead, so "click the card"
 * still opens the dialog everywhere except the parts that do something else.
 */
export function RoadmapCard({
  item,
  column,
  projectName,
  status,
  epic,
  blockers,
  dependents,
  highlighted = false,
  onHoverChange,
  onSelect,
  onSelectDependency,
}: RoadmapCardProps) {
  const t = useTranslations("roadmap");
  const playMutation = usePlayRoadmapItemMutation(item.projectId);
  const restartMutation = useRestartRoadmapItemMutation(item.projectId);
  const resumeMutation = useResumeRoadmapItemMutation(item.projectId);

  const hasExternalLink = Boolean(item.source.externalKey && item.source.url);
  const triage = item.lifecycle === "triage";
  // An agent's text stays exactly as written.
  const preview = item.discoveredFrom ? item.description : stripMarkdownPreview(item.description);

  // A failed item's last run is resumable only when it actually reached a
  // dispatched task (has a `runRef`) — mirrors the gate's own 409 condition
  // (`RoadmapGateService.resume`) so we never offer an action the server
  // would reject.
  const lastRun = item.runs[item.runs.length - 1];
  const canResume = Boolean(lastRun?.runRef);
  const failedActions: MenuButtonItem[] = [
    {
      id: "restart",
      label: t("card.restart"),
      icon: "retry",
      onSelect: () =>
        restartMutation.mutate({
          params: { projectId: item.projectId, itemId: item.id },
          body: {},
        }),
    },
    ...(canResume
      ? [
          {
            id: "resume",
            label: t("card.resume"),
            icon: "play" as const,
            onSelect: () =>
              resumeMutation.mutate({
                params: { projectId: item.projectId, itemId: item.id },
                body: {},
              }),
          },
        ]
      : []),
  ];

  return (
    <Card
      background="surface"
      data-testid={RoadmapCardTestId.Root}
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
      radius="default"
      selected={highlighted}
    >
      <Container padding="150">
        <Stack gap="100">
          <Stack align="center" direction="row" justify="between">
            <Stack align="center" direction="row" gap="75">
              <StatusDot tone={stateToneFor(column, item)} />
              {hasExternalLink ? (
                <a
                  data-testid={RoadmapCardTestId.ExternalLink}
                  href={item.source.url}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <Stack align="center" direction="row" gap="50">
                    <Typography mono size="xs" type="note" variant="secondary">
                      {item.source.externalKey}
                    </Typography>
                    <Icon aria-hidden name="arrow" size="xs" tone="faint" />
                  </Stack>
                </a>
              ) : item.source.externalKey ? (
                <Typography
                  mono
                  data-testid={RoadmapCardTestId.ExternalKey}
                  size="xs"
                  type="note"
                  variant="tertiary"
                >
                  {item.source.externalKey}
                </Typography>
              ) : null}
            </Stack>
            {/* A goal's own step: the goal engine starts it, never the board. */}
            {triage || item.goalId ? null : item.lifecycle === "failed" ? (
              <MenuButton ariaLabel={t("card.actionsLabel")} items={failedActions} size="sm" />
            ) : item.lifecycle === "todo" ? (
              <Tooltip content={t("card.play")}>
                <Button
                  aria-label={t("card.play")}
                  data-testid={RoadmapCardTestId.Play}
                  disabled={playMutation.isPending}
                  icon="play"
                  intent="ghost"
                  onClick={() =>
                    playMutation.mutate({
                      params: { projectId: item.projectId, itemId: item.id },
                      body: {},
                    })
                  }
                  size="sm"
                />
              </Tooltip>
            ) : (
              <Tooltip content={t("card.playInert")}>
                <Button
                  disabled
                  aria-label={t("card.playInert")}
                  data-testid={RoadmapCardTestId.Play}
                  icon="play"
                  intent="ghost"
                  size="sm"
                />
              </Tooltip>
            )}
          </Stack>

          <Pressable
            aria-label={t("card.openDetail", { name: item.name })}
            data-testid={RoadmapCardTestId.Open}
            onClick={onSelect}
          >
            <Stack align="stretch" gap="50">
              <Typography lines={3} size="sm" type="text" weight="semibold">
                {item.name}
              </Typography>
              {(triage ||
                item.resolution ||
                item.lifecycle === "failed" ||
                item.lifecycle === "external") && (
                <Stack wrap direction="row" gap="75">
                  {triage && (
                    <Chip dot data-testid={RoadmapCardTestId.Triage} tone="wait">
                      {t("card.triage")}
                    </Chip>
                  )}
                  {item.resolution && (
                    <Chip data-testid={RoadmapCardTestId.Resolution} tone="idle">
                      {t(
                        item.resolution === "duplicate"
                          ? "closeDialog.duplicate"
                          : "closeDialog.wontDo",
                      )}
                    </Chip>
                  )}
                  {item.lifecycle === "failed" && (
                    <Chip dot data-testid={RoadmapCardTestId.Failed} tone="bad">
                      {t("card.failed")}
                    </Chip>
                  )}
                  {item.lifecycle === "external" && (
                    <Chip dot data-testid={RoadmapCardTestId.External} tone="run">
                      {t("card.external")}
                    </Chip>
                  )}
                </Stack>
              )}
              <Typography truncate size="xs" type="note" variant="secondary">
                {preview}
              </Typography>
              {projectName && (
                <Typography mono truncate size="2xs" type="note" variant="tertiary">
                  {projectName}
                </Typography>
              )}
              {status && (
                <Typography size="xs" type="note" variant="secondary">
                  {status}
                </Typography>
              )}
            </Stack>
          </Pressable>

          {triage && <TicketActions item={item} />}

          {item.linkedPr && (
            <a
              data-testid={RoadmapCardTestId.LinkedPr}
              href={item.linkedPr.url}
              rel="noopener noreferrer"
              target="_blank"
              title={item.linkedPr.title}
            >
              <Stack align="center" direction="row" gap="50">
                <Typography mono size="xs" type="note" variant="secondary">
                  {t("card.linkedPr", { number: item.linkedPr.number })}
                </Typography>
                <Icon aria-hidden name="arrow" size="xs" tone="faint" />
              </Stack>
            </a>
          )}

          {/* Below the name, exactly as in the design mock — an attribution line
              reads as a footnote to the task, not as a heading above it. */}
          {epic && (
            <Stack align="center" data-testid={RoadmapCardTestId.Epic} direction="row" gap="75">
              <Container shrink={false} style={hueDotStyle(epicHue(epic.id))} />
              <Container grow minW0>
                <Typography mono truncate size="2xs" type="note" variant="tertiary">
                  {epic.name}
                </Typography>
              </Container>
            </Stack>
          )}

          {(blockers.length > 0 || dependents.length > 0) && (
            <Stack wrap align="center" direction="row" gap="75">
              {/*
               * One badge, not one chip per blocker (126f) — a task blocked by five
               * issues used to grow five chips and stop being scannable. The caller
               * passes only blockers not yet cleared (`isCleared`), so every one is
               * an ordinary wait. The label spends
               * the operator's two words on count instead of picking one arbitrarily
               * (D11): singular "čeká", plural "blokován (N)". Titles are data, so the
               * tooltip is composed here from `blockers`, not a translated blob (D12).
               * Click opens THIS card's own detail dialog — per-blocker click-through
               * already lives in `RoadmapItemDialog`.
               */}
              {blockers.length > 0 && (
                <Tooltip
                  content={
                    /* `as="span"` throughout: `Tooltip` renders its bubble as a
                       `<span>`, and both `Stack` and `Typography type="label|note"`
                       default to `<div>` — a block element inside an inline one is
                       invalid HTML. React inserts via DOM APIs so nothing visibly
                       breaks today, but this is the first rich-node tooltip in the
                       repo and the next one should copy something valid. */
                    <Stack as="span" data-testid={RoadmapCardTestId.BlockerTooltip} gap="25">
                      <Typography as="span" size="xs" type="label">
                        {t("card.blockedTooltipTitle")}
                      </Typography>
                      {blockers.map((blocker) => (
                        <Typography as="span" key={blocker.id} size="xs" type="note">
                          {blocker.name}
                        </Typography>
                      ))}
                    </Stack>
                  }
                >
                  <Pressable
                    data-testid={RoadmapCardTestId.Blocker}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelect();
                    }}
                  >
                    <Chip tone="wait">
                      <Icon aria-hidden name="pause" size="xs" />
                      {blockers.length === 1
                        ? t("card.blockedOne")
                        : t("card.blockedMany", { count: blockers.length })}
                    </Chip>
                  </Pressable>
                </Tooltip>
              )}
              {dependents.length > 0 &&
                (dependents.length === 1 ? (
                  <Pressable
                    data-testid={RoadmapCardTestId.Dependents}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectDependency(dependents[0]!.id);
                    }}
                  >
                    <Chip tone="idle">
                      <Icon aria-hidden name="arrow" size="xs" />
                      {t("card.blocks", { count: dependents.length })}
                    </Chip>
                  </Pressable>
                ) : (
                  <Chip data-testid={RoadmapCardTestId.Dependents} tone="idle">
                    <Icon aria-hidden name="arrow" size="xs" />
                    {t("card.blocks", { count: dependents.length })}
                  </Chip>
                ))}
            </Stack>
          )}
        </Stack>
      </Container>
    </Card>
  );
}
