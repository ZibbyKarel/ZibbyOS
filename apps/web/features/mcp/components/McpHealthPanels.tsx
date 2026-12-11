"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import type { McpProbeResult } from "@zibby/contracts";
import { Button, DataTable, Panel, Stack, StatusDot, Typography } from "@zibby/design-system";

export enum McpHealthTestId {
  State = "mcp-health-state",
  Checked = "mcp-health-checked",
  Latency = "mcp-health-latency",
  Error = "mcp-health-error",
  CheckNow = "mcp-health-check-now",
  ToolsEmpty = "mcp-health-tools-empty",
}

export interface McpHealthPanelsProps {
  lastProbe?: McpProbeResult;
  /** The probe mutation is in flight. */
  pending: boolean;
  /** Explicit operator action — the only thing that ever runs a probe. */
  onCheck: () => void;
}

type ToolRow = NonNullable<McpProbeResult["tools"]>[number];

/**
 * The MCP detail page's "Health" and "Tools" blocks, both from the server's last
 * probe (`lastProbe`). Nothing here probes on its own: "Check now" is the only trigger.
 */
export function McpHealthPanels({ lastProbe, pending, onCheck }: McpHealthPanelsProps) {
  const t = useTranslations("mcp");
  const format = useFormatter();
  // Lazy: Date.now() in render is lint-banned. Clamp so a fresh check never reads "in 0 s".
  const [now] = useState(() => Date.now());

  const state = !lastProbe ? "notChecked" : lastProbe.ok ? "ok" : "failed";
  const tone = state === "ok" ? "done" : state === "failed" ? "error" : "idle";
  const label = {
    ok: t("healthOk"),
    failed: t("healthFailed"),
    notChecked: t("healthNotChecked"),
  }[state];

  return (
    <>
      <Panel
        header={t("healthTitle")}
        headerEnd={
          <Button
            data-testid={McpHealthTestId.CheckNow}
            icon="refresh"
            intent="ghost"
            loading={pending}
            onClick={onCheck}
            size="sm"
          >
            {t("healthCheckNow")}
          </Button>
        }
        padding="200"
      >
        <Stack gap="75">
          <Stack wrap align="center" direction="row" gap="75">
            <StatusDot tone={tone} />
            <Typography data-testid={McpHealthTestId.State} type="bodySm">
              {label}
            </Typography>
            {lastProbe && (
              <Typography data-testid={McpHealthTestId.Checked} type="bodySm" variant="secondary">
                {t("healthChecked", {
                  when: format.relativeTime(
                    new Date(lastProbe.checkedAt),
                    Math.max(now, Date.parse(lastProbe.checkedAt)),
                  ),
                })}
              </Typography>
            )}
            {lastProbe?.latencyMs !== undefined && (
              <Typography
                mono
                data-testid={McpHealthTestId.Latency}
                size="xs"
                type="note"
                variant="tertiary"
              >
                {t("healthLatency", { ms: lastProbe.latencyMs })}
              </Typography>
            )}
          </Stack>
          {lastProbe && !lastProbe.ok && lastProbe.error && (
            <Typography data-testid={McpHealthTestId.Error} type="bodySm" variant="secondary">
              {lastProbe.error}
            </Typography>
          )}
        </Stack>
      </Panel>
      <Panel header={t("toolsTitle")} padding="200">
        <DataTable<ToolRow>
          columns={[
            {
              key: "name",
              label: t("toolName"),
              width: "xl",
              render: (tool) => (
                <Typography mono size="xs" type="note">
                  {tool.name}
                </Typography>
              ),
            },
            { key: "description", label: t("toolDescription"), width: "flex", hideOnPhone: true },
          ]}
          empty={
            <Typography data-testid={McpHealthTestId.ToolsEmpty} type="bodySm" variant="secondary">
              {t("toolsEmpty")}
            </Typography>
          }
          getRowKey={(tool) => tool.name}
          rows={lastProbe?.tools ?? []}
        />
      </Panel>
    </>
  );
}
