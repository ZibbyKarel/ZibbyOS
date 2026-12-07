"use client";

import type { Automation } from "@zibby/contracts";
import {
  BoardLine,
  BoardRow,
  BoardText,
  Container,
  Dropdown,
  Stack,
  Toggle,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { QueryError } from "../../../components/LoadError/QueryError";
import { useUpdateAutomationMutation } from "../../automations/mutations";
import { useAutomationsQuery } from "../../automations/queries";
import type { BridgeWidgetProps, WidgetSettingsProps } from "./registry";
import { useWidgetReport } from "./useWidgetReport";

export enum AutomationsWidgetTestId {
  Row = "automations-widget-row",
  Empty = "automations-widget-empty",
  Select = "automations-widget-select",
}

const label = (a: Automation) => a.name ?? a.id;

/**
 * Automations — each with an on/off toggle. `scope.automationIds` picks which (ids that no
 * longer exist are ignored); absent / empty = all. A row click opens the automation.
 */
export function AutomationsWidget({
  widget,
  onEmptyChange,
  onCountChange,
  selection,
  onOpen,
  sheetSide,
}: BridgeWidgetProps) {
  const t = useTranslations();
  const query = useAutomationsQuery();
  const update = useUpdateAutomationMutation();
  const picked = widget.scope?.automationIds;
  const rows = (query.data ?? []).filter((a) => !picked?.length || picked.includes(a.id));
  useWidgetReport(
    {
      loading: query.isPending,
      you: 0,
      count: query.isPending ? undefined : rows.length,
      failed: query.isError,
    },
    { onEmptyChange, onCountChange },
  );

  if (query.isError) return <QueryError onRetry={() => void query.refetch()} variant="block" />;
  if (query.isPending) return null;
  if (rows.length === 0)
    return (
      <Container padding="150">
        <Typography
          data-testid={AutomationsWidgetTestId.Empty}
          size="caption"
          type="note"
          variant="secondary"
        >
          {t("bridge.widget.automations.empty")}
        </Typography>
      </Container>
    );
  return (
    <Stack gap="25">
      {rows.map((a) => {
        const key = `${widget.id}:${a.id}`;
        return (
          <BoardRow
            action={
              <Toggle
                checked={a.enabled}
                disabled={update.isPending && update.variables?.params.id === a.id}
                label={label(a)}
                onChange={(enabled) => update.mutate({ params: { id: a.id }, body: { enabled } })}
                size="sm"
              />
            }
            key={a.id}
            onClick={() =>
              onOpen({
                kind: "automation",
                id: a.id,
                widgetId: widget.id,
                key,
                href: `/work/automations/${a.id}`,
              })
            }
            rowKey={key}
            selected={selection?.key === key}
            shape="list"
            sheetSide={sheetSide}
            tone={a.enabled ? "working" : "idle"}
          >
            <BoardLine gap="8">
              <BoardText
                truncate
                data-testid={AutomationsWidgetTestId.Row}
                kind="rowTitle"
                title={label(a)}
              >
                {label(a)}
              </BoardText>
            </BoardLine>
          </BoardRow>
        );
      })}
    </Stack>
  );
}

/** Settings: which automations the widget lists, saved as `scope.automationIds` (none = all). */
export function AutomationsWidgetSettings({ draft, onChange }: WidgetSettingsProps) {
  const t = useTranslations();
  const tf = useTranslations("bridge.filterControls");
  const { data: automations = [] } = useAutomationsQuery();
  const pick = t("bridge.widget.automations.pick");
  return (
    <Stack data-testid={AutomationsWidgetTestId.Select} gap="75">
      <Typography size="sm" type="note" variant="secondary">
        {pick}
      </Typography>
      <Dropdown
        multi
        showSelectAll
        aria-label={pick}
        deselectAllLabel={tf("deselectAll")}
        onChange={(ids) =>
          onChange({ ...draft, scope: ids.length ? { automationIds: ids } : undefined })
        }
        options={automations.map((a) => ({ value: a.id, label: label(a) }))}
        selectAllLabel={tf("selectAll")}
        value={draft.scope?.automationIds ?? []}
      />
    </Stack>
  );
}
