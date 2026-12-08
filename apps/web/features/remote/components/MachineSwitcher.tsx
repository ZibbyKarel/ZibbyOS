"use client";

import { type ReactNode, useState } from "react";
import { useTranslations } from "next-intl";
import {
  Button,
  Chip,
  MenuButton,
  type MenuButtonEntry,
  Row,
  StatusDot,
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
  Dot = "machine-switcher-dot",
  Back = "machine-switcher-back",
}

/**
 * Top-bar machine switcher (todo-40): which machine this UI drives, with a live dot for its
 * API. In the desktop app a menu switches between this computer and the known remote
 * instances (main relaunches the app) and adds one; in remote mode it reads "Remote: <name>"
 * with a "Back to this computer" button beside it. A plain browser gets a static chip.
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
  const tone = health.isSuccess ? "done" : "error";

  if (!bridge) {
    return (
      <Chip dot data-testid={MachineSwitcherTestId.Root} tone={tone}>
        {name}
      </Chip>
    );
  }

  const remote = target?.mode === "remote";
  const items: MenuButtonEntry[] = [
    {
      id: "local",
      label: t("thisComputer"),
      trailing: target?.localName ?? undefined,
      onSelect: () => switchTo.mutate(null),
    },
    ...(instances.data ?? []).map((instance) => ({
      id: `instance-${instance.instanceId}`,
      label: instance.name,
      trailing: t(instance.online ? "online" : "offline"),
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
        renderTrigger={(props) => (
          <Button
            {...props}
            data-testid={MachineSwitcherTestId.Trigger}
            intent="ghost"
            onClick={() => {
              props.onClick();
              void instances.refetch();
            }}
            size="sm"
            title={t("menuAria")}
          >
            <StatusDot
              data-testid={MachineSwitcherTestId.Dot}
              data-tone={tone}
              size="75"
              tone={tone}
            />
            {remote ? t("chip", { name }) : name}
          </Button>
        )}
      />
      {remote && (
        <Button
          data-testid={MachineSwitcherTestId.Back}
          intent="secondary"
          onClick={() => switchTo.mutate(null)}
          size="sm"
        >
          {t("back")}
        </Button>
      )}
      {addOpen && <AddInstanceDialog open onClose={() => setAddOpen(false)} />}
    </Row>
  );
}
