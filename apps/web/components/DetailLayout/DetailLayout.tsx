"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import {
  type BreadcrumbProps,
  Container,
  EntityHeader,
  type IconName,
  IconTile,
  Stack,
  StatusDot,
  type SubNavLinkComponent,
  Typography,
  WideSplit,
} from "@zibby/design-system";
import { PageBreadcrumb } from "../layout/PageBreadcrumb";
import { PageContainer } from "../PageContainer/PageContainer";

export enum DetailLayoutTestId {
  Root = "detail-layout",
  Side = "detail-layout-side",
  SaveState = "detail-layout-save-state",
}

/** Save state of the page form: dot + words next to the actions. Absent = nothing to say yet. */
export type DetailSaveState = "unsaved" | "saving" | "saved";

const SAVE_TONE = { unsaved: "wait", saving: "working", saved: "done" } as const;

export interface DetailLayoutProps {
  /** Unsaved / Saving / Saved indicator, left of the actions. */
  saveState?: DetailSaveState;
  breadcrumb: BreadcrumbProps["items"];
  /** Page actions, top right of the hero (secondary first, the one primary Save last). Inline
   *  rather than portalled into the shell's sub-nav: settings routes have no actions slot. */
  actions?: ReactNode;
  /** Hero glyph in a neutral tile. */
  icon: IconName;
  /** Replaces the default tile (e.g. a tile wrapped in an engine badge). */
  mark?: ReactNode;
  /** Small line above the title, e.g. "Skill · Local". */
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** Neutral meta tags under the title (mono for paths, versions, cron …). */
  tags?: ReactNode;
  /** Right slot of the hero: a state pill or the Active switch. */
  status?: ReactNode;
  /** Side column cards (~392px); omitted = one column. */
  side?: ReactNode;
  /** Main column cards. */
  children: ReactNode;
}

/**
 * The one detail template for registry items, integration accounts and automations:
 * breadcrumb row with the page actions, a hero (tile, eyebrow, 22px title, description,
 * tags, state on the right) and a body of two card columns (main | side).
 */
export function DetailLayout({
  breadcrumb,
  actions,
  saveState,
  icon,
  mark,
  eyebrow,
  title,
  description,
  tags,
  status,
  side,
  children,
}: DetailLayoutProps) {
  const t = useTranslations("common");
  return (
    <Container data-testid={DetailLayoutTestId.Root} padding={["0", "350", "400", "350"]}>
      <PageContainer>
        <PageBreadcrumb items={breadcrumb} linkComponent={Link as SubNavLinkComponent} />
        <EntityHeader
          actions={
            actions || saveState ? (
              <Stack wrap align="center" direction="row" gap="100">
                {saveState && (
                  <Stack
                    align="center"
                    data-testid={DetailLayoutTestId.SaveState}
                    direction="row"
                    gap="75"
                  >
                    <StatusDot
                      aria-hidden
                      pulse={saveState === "saving"}
                      tone={SAVE_TONE[saveState]}
                    />
                    <Typography type="label" variant="secondary">
                      {t(`saveState.${saveState}`)}
                    </Typography>
                  </Stack>
                )}
                {actions}
              </Stack>
            ) : undefined
          }
          aside={status}
          chips={tags}
          eyebrow={
            eyebrow ? (
              <Typography type="label" variant="tertiary">
                {eyebrow}
              </Typography>
            ) : undefined
          }
          lede={description}
          mark={mark ?? <IconTile glyph={icon} radius="default" size="lg" tone="neutral" />}
          title={title}
          variant="detail"
        />
        <Container padding={["250", "0", "0", "0"]}>
          <WideSplit
            aside={
              side ? (
                <Stack data-testid={DetailLayoutTestId.Side} gap="200">
                  {side}
                </Stack>
              ) : undefined
            }
            layout="side"
          >
            <Stack gap="200">{children}</Stack>
          </WideSplit>
        </Container>
      </PageContainer>
    </Container>
  );
}
