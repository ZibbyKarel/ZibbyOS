"use client";

import { type ReactNode, useState } from "react";
import { useTranslations } from "next-intl";
import {
  Button,
  Chip,
  Container,
  MenuButton,
  type MenuButtonEntry,
  Row,
  StatusDot,
  Typography,
} from "@zibby/design-system";
import { useHealthQuery } from "../../health";
import { useMachineIdentityQuery } from "../../machine";
import { useSwitchInstanceMutation } from "../mutations";
import { useDesktopInstancesQuery } from "../queries";
import { useDesktopBridge } from "../useDesktopBridge";
import { AddInstanceDialog } from "./AddInstanceDialog";

export enum MachineSwitcherTestId {
  Root = "machine-switcher",
  Trigger = "machine-switcher-trigger",
  Back = "machine-switcher-back",
  Error = "machine-switcher-error",
}

/** Long machine names are cut with an ellipsis so the header keeps its zones. */
const NAME_MAX_WIDTH = "200px";

/**
 * Top-bar machine switcher (todo-40): which machine this UI drives, with a live dot for its
 * API (also spoken in the accessible name, never colour alone). In the desktop app a menu
 * switches between this computer and the known remote instances (main relaunches the app) and
 * adds one; in remote mode it reads "Remote: <name>" with a "Back to this computer" button
 * beside it. A plain browser gets a static chip.
 */
export function MachineSwitcher(): ReactNode {
  const t = useTranslations("remote");
  const { target, instances: bridge } = useDesktopBridge();
  const { data: identity } = useMachineIdentityQuery();
  const health = useHealthQuery();
  const instances = useDesktopInstancesQuery();
  const switchTo = useSwitchInstanceMutation();
  const [addOpen, setAddOpen] = useState(false);

  // An offline remote has no identity, so the target's name keeps the chip labelled.
  const name = identity?.name ?? identity?.hostname ?? target?.name ?? "";
  const online = health.isSuccess;
  const tone = online ? "done" : "error";
  const remote = target?.mode === "remote";
  const label = remote ? t("chip", { name }) : name;
  const stateAria = t("stateAria", { label, state: t(online ? "online" : "offline") });

  if (!bridge) {
    return (
      <Chip
        dot
        aria-label={stateAria}
        data-testid={MachineSwitcherTestId.Root}
        role="img"
        tone={tone}
      >
        {name}
      </Chip>
    );
  }

  // `"cancelled"` (the operator kept busy runs) stays silent; only a rejection is shown.
  const pending = switchTo.isPending;
  const items: MenuButtonEntry[] = [
    {
      id: "local",
      label: t("thisComputer"),
      trailing: target?.localName ?? undefined,
      disabled: pending,
      onSelect: () => switchTo.mutate(null),
    },
    ...(instances.data ?? []).map((instance) => ({
      id: `instance-${instance.instanceId}`,
      label: instance.name,
      trailing: t(instance.online ? "online" : "offline"),
      disabled: pending,
      onSelect: () => switchTo.mutate(instance.instanceId),
    })),
    { id: "divider", divider: true },
    { id: "add", label: t("add"), icon: "plus", onSelect: () => setAddOpen(true) },
  ];

  return (
    <Row align="center" data-testid={MachineSwitcherTestId.Root} gap="100">
      <MenuButton
        ariaLabel={t("menuAria")}
        items={items}
        renderTrigger={(props, open) => (
          <Button
            {...props}
            aria-label={stateAria}
            data-testid={MachineSwitcherTestId.Trigger}
            intent="ghost"
            onClick={() => {
              // Probe the instances on open only, never on the closing click.
              if (!open) void instances.refetch();
              props.onClick();
            }}
            size="sm"
            title={t("menuAria")}
          >
            <StatusDot size="75" tone={tone} />
            {/* Capped width; the inner flex row makes the label a block so it gets the ellipsis. */}
            <Container as="span" maxWidth={NAME_MAX_WIDTH} minWidth="0">
              <Row as="span">
                <Typography truncate as="span" type="body">
                  {label}
                </Typography>
              </Row>
            </Container>
          </Button>
        )}
      />
      {remote && (
        <Button
          data-testid={MachineSwitcherTestId.Back}
          disabled={pending}
          intent="secondary"
          loading={pending}
          onClick={() => switchTo.mutate(null)}
          size="sm"
        >
          {t("back")}
        </Button>
      )}
      {switchTo.isError && (
        <Chip data-testid={MachineSwitcherTestId.Error} role="alert" tone="error">
          {t("switchFailed")}
        </Chip>
      )}
      {addOpen && <AddInstanceDialog open onClose={() => setAddOpen(false)} />}
    </Row>
  );
}
