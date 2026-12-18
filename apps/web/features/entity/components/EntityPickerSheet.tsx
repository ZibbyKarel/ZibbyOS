"use client";

import Link from "next/link";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { Sheet, Stack } from "@zibby/design-system";

export enum EntityPickerSheetTestId {
  Root = "entity-picker-sheet",
  Item = "entity-picker-item",
}

export interface EntityPickerSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  items: { id: string; label: string; href: Route | string }[];
}

/** Sheet listing teams or projects as real links (opened from a ribbon count pill). */
export function EntityPickerSheet({ open, onClose, title, items }: EntityPickerSheetProps) {
  const tk = useTranslations();
  return (
    <Sheet
      ariaLabel={title}
      closeLabel={tk("common.close")}
      onClose={onClose}
      open={open}
      title={title}
    >
      <Stack data-testid={EntityPickerSheetTestId.Root} gap="100">
        {items.map((i) => (
          <Link
            data-testid={EntityPickerSheetTestId.Item}
            href={i.href as Route}
            key={i.id}
            onClick={onClose}
          >
            {i.label}
          </Link>
        ))}
      </Stack>
    </Sheet>
  );
}
