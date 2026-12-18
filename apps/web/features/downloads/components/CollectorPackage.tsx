"use client";

import type { DragEvent } from "react";
import { useTranslations } from "next-intl";
import type { CollectorPackage as Package } from "@zibby/contracts";
import {
  Button,
  Checkbox,
  Container,
  Icon,
  MenuButton,
  Stack,
  Typography,
} from "@zibby/design-system";

export enum CollectorPackageTestId {
  Header = "download-collector-package",
  Add = "download-collector-package-add",
}

export interface CollectorPackageProps {
  pkg: Package;
  destination: string;
  count: number;
  disabled: boolean;
  /** Every link of the package is picked. */
  picked: boolean;
  /** Picks or unpicks all of its links. */
  onPick: (next: boolean) => void;
  /** Adds the package's links to downloads now. */
  onAdd: () => void;
  /** The package holds more links than one batch takes. */
  addDisabled?: boolean;
  onRename: () => void;
  onChangeDestination: () => void;
  /** Dissolves the package; its links stay in the collector. */
  onUngroup: () => void;
  onDragStart: () => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
  onDragEnd: () => void;
}

/**
 * The header row of a package: checkbox (all its links), name, destination, link count, "+" and its ⋯ actions.
 * Links dropped on it join it.
 */
export function CollectorPackage({
  pkg,
  destination,
  count,
  disabled,
  picked,
  onPick,
  onAdd,
  addDisabled = false,
  onRename,
  onChangeDestination,
  onUngroup,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: CollectorPackageProps) {
  const t = useTranslations("downloads.collector");
  return (
    <div
      aria-description={t("moveHint")}
      data-testid={`${CollectorPackageTestId.Header}-${pkg.id}`}
      draggable={!disabled}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", pkg.name);
        onDragStart();
      }}
      onDrop={onDrop}
    >
      <Stack align="center" direction="row" gap="100">
        <Checkbox
          checked={picked}
          disabled={disabled}
          label={pkg.name}
          onChange={onPick}
          size="sm"
        />
        <Icon aria-hidden name="stack" size="sm" tone="dim" />
        <Container grow minW0>
          <Typography truncate size="sm" type="h3">
            {pkg.name}
          </Typography>
        </Container>
        <Container minW0 maxWidth="16rem">
          <Typography truncate size="sm" title={destination} type="note" variant="tertiary">
            {destination}
          </Typography>
        </Container>
        <Typography size="sm" type="note" variant="tertiary">
          {t("packageCount", { count })}
        </Typography>
        <Button
          aria-label={t("addPackage", { name: pkg.name })}
          data-testid={`${CollectorPackageTestId.Add}-${pkg.id}`}
          disabled={disabled || addDisabled}
          icon="plus"
          intent="ghost"
          onClick={onAdd}
          size="sm"
        />
        <MenuButton
          ariaLabel={t("packageActions", { name: pkg.name })}
          disabled={disabled}
          intent="ghost"
          items={[
            { id: "rename", label: t("rename"), icon: "edit", onSelect: onRename },
            {
              id: "destination",
              label: t("changeDestination"),
              icon: "folder",
              onSelect: onChangeDestination,
            },
            { id: "ungroup", label: t("ungroup"), icon: "stack", onSelect: onUngroup },
          ]}
          size="sm"
        />
      </Stack>
    </div>
  );
}
