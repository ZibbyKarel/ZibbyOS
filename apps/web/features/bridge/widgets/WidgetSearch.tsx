"use client";

import { Container, SearchInput } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useState } from "react";

export enum WidgetSearchTestId {
  Root = "widget-search",
}

export interface WidgetSearchProps {
  open?: boolean;
  value: string;
  onChange: (q: string) => void;
}

/** The search row a widget shows under its header while the header magnifier toggle is on. */
export function WidgetSearch({ open, value, onChange }: WidgetSearchProps) {
  const t = useTranslations("bridge");
  if (!open) return null;
  return (
    <Container data-testid={WidgetSearchTestId.Root} padding={["100", "150"]}>
      <SearchInput
        autoFocus
        ariaLabel={t("search")}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t("search")}
        value={value}
      />
    </Container>
  );
}

/** A widget's live search text; "" while the search is closed (closing resets it). */
export function useWidgetSearch(open: boolean): [string, (q: string) => void] {
  const [query, setQuery] = useState("");
  if (!open && query) setQuery("");
  return [open ? query : "", setQuery];
}
