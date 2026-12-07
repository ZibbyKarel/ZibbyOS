"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import type { Project } from "@zibby/contracts";
import { MenuButton, type MenuButtonItem } from "@zibby/design-system";
import { ConfirmDeleteDialog } from "../../../components/ConfirmDeleteDialog/ConfirmDeleteDialog";
import type { EntityT } from "../useEntityT";

export interface LinkProjectMenuProps {
  /** Projects not linked here yet. */
  candidates: Project[];
  /** The candidate's current owner (company / team name), if any. */
  ownerOf: (p: Project) => string | undefined;
  onLink: (projectId: string) => void;
  t: EntityT;
}

/**
 * The "+" menu of the company and team pages: one item per candidate project (its
 * current owner as the description). An unowned project links in one click; one that
 * already belongs elsewhere asks first, because moving it changes what its runs inherit.
 */
export function LinkProjectMenu({ candidates, ownerOf, onLink, t }: LinkProjectMenuProps) {
  const tk = useTranslations();
  const [moving, setMoving] = useState<{ project: Project; owner: string } | null>(null);

  const items: MenuButtonItem[] =
    candidates.length === 0
      ? [{ id: "none", label: t("inline.noCandidates"), disabled: true }]
      : candidates.map((p) => {
          const owner = ownerOf(p);
          return {
            id: p.id,
            label: p.name,
            description: owner,
            onSelect: () => (owner ? setMoving({ project: p, owner }) : onLink(p.id)),
          };
        });

  return (
    <>
      <MenuButton ariaLabel={t("company.projects.addExisting")} icon="plus" items={items} />
      {moving && (
        <ConfirmDeleteDialog
          body={t("inline.moveBody", { project: moving.project.name, owner: moving.owner })}
          cancelLabel={tk("common.cancel")}
          confirmLabel={t("inline.moveConfirm")}
          icon="link"
          onCancel={() => setMoving(null)}
          onConfirm={() => {
            onLink(moving.project.id);
            setMoving(null);
          }}
          title={t("inline.moveTitle")}
        />
      )}
    </>
  );
}
