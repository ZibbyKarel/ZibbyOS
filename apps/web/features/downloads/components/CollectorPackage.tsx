"use client";

import type { DragEvent } from "react";
import { useTranslations } from "next-intl";
import type { CollectorPackage as Package } from "@zibby/contracts";
import { Container, Icon, MenuButton, Stack, Typography } from "@zibby/design-system";

export enum CollectorPackageTestId {
  Header = "download-collector-package",
}

export interface CollectorPackageProps {
  pkg: Package;
  destination: string;
  count: number;
  disabled: boolean;
  onRename: () => void;
  onChangeDestination: () => void;
  onRemove: () => void;
  onDragStart: () => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
  onDragEnd: () => void;
}

/** The header row of a package: name, destination, link count and its ⋯ actions. Links dropped on it join it. */
export function CollectorPackage({
  pkg,
  destination,
  count,
  disabled,
  onRename,
  onChangeDestination,
  onRemove,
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
            { id: "sep", divider: true },
            {
              id: "remove",
              label: t("removeOne"),
              icon: "trash",
              danger: true,
              onSelect: onRemove,
            },
          ]}
          size="sm"
        />
      </Stack>
    </div>
  );
}
