"use client";

import { Container, SheetPresentationContext, Stack, ZibbyPanelHeader } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import type { SheetAnchor } from "../bridge/state/measure";
import { selectionLabel, useSheetHistory } from "../bridge/state/sheetHistory";
import { SheetForSelection } from "../bridge/components/sheets/SheetForSelection";
import type { SheetFrame } from "../bridge/components/sheets/sheetTypes";
import type { BridgeSelection } from "../bridge/widgets/registry";

export enum ZibbyDetailPanelTestId {
  Root = "zibby-detail-panel",
}

export interface ZibbyDetailPanelProps {
  selection: BridgeSelection;
  full: boolean;
  onToggleFull: () => void;
  onClose: () => void;
  /** Opens another entity: replaces the selection (the sheet's own back stack leads back). */
  onOpen: (selection: BridgeSelection) => void;
}

/** A selection only carries an id; keep a long one (path, url) from filling the header. */
const shortTitle = (label: string) => (label.length > 48 ? `${label.slice(0, 47)}…` : label);

/** The `panel` presentation ignores geometry; the sheets just need an anchor value. */
const NO_ANCHOR: SheetAnchor = {
  side: "r",
  left: 0,
  width: 0,
  top: 0,
  height: 0,
  eL: 0,
  eT: 0,
  eH: 0,
};

/**
 * A Bridge detail sheet docked in the chat overlay's side slot (todo #17): the very same sheet
 * the dashboard anchors beside a row, rendered with the DS `panel` presentation, so it fills the
 * slot. Links inside the sheet stay in the slot (with a back button); the toolbar carries the
 * split / full toggle the artifact canvas has, the sheet's own ✕ closes it.
 */
export function ZibbyDetailPanel({
  selection,
  full,
  onToggleFull,
  onClose,
  onOpen,
}: ZibbyDetailPanelProps) {
  const t = useTranslations("zibby.detail");
  const tKind = useTranslations("zibby.detailKind");
  const tBridge = useTranslations("bridge.sheet");
  const tCommon = useTranslations("common");
  const history = useSheetHistory(selection, onOpen);
  const prev = history.prev;
  const frame: SheetFrame = {
    nav: {
      ...(prev && {
        onBack: history.back,
        backLabel: selectionLabel(prev),
        backAriaLabel: tBridge("back", { label: selectionLabel(prev) }),
      }),
      copyLabel: tCommon("copyId"),
      copiedLabel: tCommon("copied"),
    },
    expanded: false,
    onExpandedChange: () => {},
  };

  return (
    <Container data-testid={ZibbyDetailPanelTestId.Root} height="100%">
      <Stack fill direction="col" gap="0">
        <ZibbyPanelHeader
          full={full}
          fullLabel={full ? t("backToChat") : t("full")}
          icon="stack"
          kind={tKind(selection.kind)}
          onClose={onClose}
          onToggleFull={onToggleFull}
          title={shortTitle(selectionLabel(selection))}
        />
        <Container grow minHeight="0" position="relative">
          <SheetPresentationContext value="panel">
            <SheetForSelection
              anchor={NO_ANCHOR}
              frame={frame}
              onClose={onClose}
              onOpen={history.open}
              selection={selection}
            />
          </SheetPresentationContext>
        </Container>
      </Stack>
    </Container>
  );
}
