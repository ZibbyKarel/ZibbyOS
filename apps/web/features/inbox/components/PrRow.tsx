"use client";

import type { InboxPr } from "@zibby/contracts";
import {
  Avatar,
  BoardPill,
  Card,
  CardContent,
  Container,
  Pressable,
  Row,
  RowRevealActions,
  RowRevealGroup,
  Stack,
  StateGlyph,
  Tag,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { prCiState, prReviewState } from "../../bridge/state/prStatus";
import { CI_ICON } from "../../bridge/widgets/PrFilterControls";
import { CI_TONE } from "../../bridge/widgets/PrsWidget";
import { prState } from "../inbox";
import { inFlight, runsOf } from "../state/prActions";
import { useElapsedLabel } from "../useElapsedLabel";
import { PrActions, hasPrActions } from "./PrActions";

export enum PrRowTestId {
  Root = "inbox-pr-row",
  Title = "inbox-pr-title",
  Meta = "inbox-pr-meta",
  State = "inbox-pr-state",
  On = "inbox-pr-on",
  Waits = "inbox-pr-waits",
  Actions = "inbox-pr-actions",
  Ci = "inbox-pr-ci",
}

export interface PrRowProps {
  pr: InboxPr;
  now: number;
  /** Project name for the meta line; falls back to the repo. */
  projectName?: string | undefined;
  /** The selected PR (`?pr=`, else the first group's root). */
  focused?: boolean;
  onSelect: (pr: InboxPr) => void;
  /** The PR this one is stacked on (`parentPr`) — "ON #n". */
  parent?: InboxPr | undefined;
  /** Unready ancestors (`prWaits`) — "· WAITS ON #a, #b". */
  waits: InboxPr[];
  /** `prBaseLabel` — handed to the action row ("Rebase on …"). */
  baseLabel: string;
  /** The whole stack the PR belongs to (2+ PRs) — switches "Update branch" to "Update stack". */
  stack?: readonly InboxPr[];
}

/**
 * One PR row: the round CI glyph, the title, a mono meta line (`#n` · project · avatar + author ·
 * age), "On #parent · Waits on …", the CI failing / conflict chips, the state word at the right
 * (an amber pill when the review waits for you) and the action row — revealed on hover / focus,
 * always shown on touch, on the selected row and while a ZIBBY run reports in it. The selected row is neutral
 * (raised surface + stronger hairline), never amber. A click selects the PR; clicks in the action row
 * (buttons, portalled menus) don't.
 */
export function PrRow({
  pr,
  now,
  projectName,
  focused,
  onSelect,
  parent,
  waits,
  baseLabel,
  stack,
}: PrRowProps) {
  const t = useTranslations("inboxPage.prs");
  const tCi = useTranslations("bridge.widgets.prs.ci");
  const elapsedLabel = useElapsedLabel();
  const state = prState(pr);
  const ci = prCiState(pr);
  const needsYou = pr.bucket !== "mine" && prReviewState(pr) === "review";
  const stateLabel = t(`state.${state.key}`, { team: pr.reviewTeam ?? "" });
  const author = pr.authorName ?? pr.author;
  // The action row also reports a running / failed ZIBBY run — that state never hides.
  const showsRun = runsOf(pr).some((r) => inFlight(r) || r.state === "failed");
  return (
    <Card
      interactive
      background={focused ? "raised" : "background"}
      {...(focused && { borderTone: "line-2" as const })}
      // `data-rk` lets a stacked parent's `IndentRail variant="stack"` draw this row's elbow tick.
      data-rk={pr.url}
      data-testid={`${PrRowTestId.Root}-${pr.number}`}
      onClick={() => onSelect(pr)}
      radius="lg"
    >
      <CardContent padding={["150", "150"]}>
        <RowRevealGroup>
          <Row align="start" gap="150">
            <StateGlyph
              data-testid={PrRowTestId.Ci}
              icon={CI_ICON[ci].name}
              label={tCi(ci)}
              spin={ci === "running"}
              tone={CI_TONE[ci]}
            />
            <Container grow minW0>
              <Stack gap="100">
                <Stack gap="50">
                  <Pressable
                    aria-current={focused ? "true" : undefined}
                    data-testid={PrRowTestId.Title}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelect(pr);
                    }}
                  >
                    <Typography wrapAnywhere type="bodySm" weight="medium">
                      {pr.title}
                    </Typography>
                  </Pressable>
                  <Row wrap data-testid={PrRowTestId.Meta} gap="75">
                    <Typography mono type="labelSm" variant="secondary">
                      #{pr.number}
                    </Typography>
                    <Typography type="labelSm" variant="secondary">
                      · {projectName ?? pr.repo} ·
                    </Typography>
                    <Avatar name={author} size="xs" src={pr.authorAvatarUrl} title={author} />
                    <Typography type="labelSm" variant="secondary">
                      {author} · {elapsedLabel(pr.createdAt, now)}
                    </Typography>
                  </Row>
                  {(parent || waits.length > 0) && (
                    <Row wrap gap="75">
                      {parent && (
                        <Typography data-testid={PrRowTestId.On} type="labelSm">
                          {t("on", { base: `#${parent.number}` })}
                        </Typography>
                      )}
                      {waits.length > 0 && (
                        <Typography data-testid={PrRowTestId.Waits} type="labelSm">
                          {t("waitsOn", { prs: waits.map((w) => `#${w.number}`).join(", ") })}
                        </Typography>
                      )}
                    </Row>
                  )}
                  {(ci === "failing" || ci === "conflict") && (
                    <Row wrap gap="75">
                      <Tag tone={ci === "failing" ? "error" : "blocked"}>{tCi(ci)}</Tag>
                    </Row>
                  )}
                </Stack>
                {hasPrActions(pr) && (
                  // Its own click zone — buttons / portalled menus never select the row.
                  <Container
                    cursor="auto"
                    data-testid={PrRowTestId.Actions}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <RowRevealActions always={focused || showsRun}>
                      <PrActions baseLabel={baseLabel} pr={pr} {...(stack ? { stack } : {})} />
                    </RowRevealActions>
                  </Container>
                )}
              </Stack>
            </Container>
            <Container shrink={false}>
              {needsYou ? (
                <BoardPill data-testid={PrRowTestId.State} tone="you">
                  {stateLabel}
                </BoardPill>
              ) : (
                <Typography data-testid={PrRowTestId.State} type="labelSm" variant="secondary">
                  {stateLabel}
                </Typography>
              )}
            </Container>
          </Row>
        </RowRevealGroup>
      </CardContent>
    </Card>
  );
}
