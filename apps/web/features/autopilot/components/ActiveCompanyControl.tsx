"use client";

import {
  Avatar,
  Container,
  Icon,
  Sheet,
  Stack,
  Typography,
  ZibbySectionCompanyButton,
  ZibbyStatusLink,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useCompaniesQuery } from "../../companies";
import { useMachineConfigQuery, useUpdateMachineConfigMutation } from "../../machine";
import { activeCompanyView } from "../activeCompany";
import { ModePopover } from "./ModePopover";

export enum ActiveCompanyControlTestId {
  Option = "active-company-option",
}

export interface ActiveCompanyControlProps {
  /** Phone toolbar: logo-only segment, the picker opens as a bottom sheet. */
  compact?: boolean;
}

/**
 * The company segment of the header's Zibby section: which company this machine arms
 * automations, watchers and goals for (`machine.companies`), and a picker to switch it.
 * Renders as a single element so `ZibbySection` can round it as its last child.
 */
export function ActiveCompanyControl({ compact = false }: ActiveCompanyControlProps) {
  const t = useTranslations("autopilot");
  const tc = useTranslations("common");
  const { data: companies } = useCompaniesQuery();
  const { data: config } = useMachineConfigQuery();
  const update = useUpdateMachineConfigMutation();
  const [open, setOpen] = useState(false);
  if (!companies || !config || companies.length === 0) return null;

  const view = activeCompanyView(companies, config.companies);
  const name =
    view.kind === "one"
      ? view.company.name
      : view.kind === "many"
        ? t("companyMany", { count: view.count })
        : view.kind === "unknown"
          ? t("companyUnknown")
          : t("companyAll");
  const logo =
    view.kind === "one" ? (
      <Avatar name={view.company.name} size="sm" src={view.company.logo} />
    ) : (
      <Icon name="building" size="md" />
    );
  const current = view.kind === "one" ? view.company.id : view.kind === "all" ? "all" : null;
  const pick = (id: string | null) => {
    update.mutate({ body: { companies: id ? [id] : [] } });
    setOpen(false);
  };

  const picker = (
    <Container padding="150">
      <Stack gap="25">
        <Typography size="xs" type="note">
          {t("companyMenuHint")}
        </Typography>
        <ZibbyStatusLink
          aria-current={current === "all" ? "true" : undefined}
          data-testid={`${ActiveCompanyControlTestId.Option}-all`}
          highlight={current === "all"}
          icon="building"
          label={t("companyAll")}
          onClick={() => pick(null)}
          trailing="none"
        />
        {companies.map((c) => (
          <ZibbyStatusLink
            aria-current={current === c.id ? "true" : undefined}
            data-testid={`${ActiveCompanyControlTestId.Option}-${c.id}`}
            highlight={current === c.id}
            icon={<Avatar name={c.name} size="sm" src={c.logo} />}
            key={c.id}
            label={c.name}
            onClick={() => pick(c.id)}
            trailing="none"
          />
        ))}
      </Stack>
    </Container>
  );
  const segment = {
    "aria-label": t("companyAria", { name }),
    label: compact ? undefined : name,
    logo,
    title: name,
  };

  if (!compact) {
    return (
      <ModePopover
        ariaLabel={t("companyMenuLabel")}
        onOpenChange={setOpen}
        open={open}
        trigger={(props) => <ZibbySectionCompanyButton {...props} {...segment} />}
        width={320}
      >
        {picker}
      </ModePopover>
    );
  }
  // One <span> keeps the segment the section's last child even while the sheet is open.
  return (
    <span>
      <ZibbySectionCompanyButton
        {...segment}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      />
      {/* Portalled so the sheet does not inherit the ZibbySection tint. */}
      {typeof document !== "undefined" &&
        createPortal(
          <Sheet
            ariaLabel={t("companyMenuLabel")}
            closeLabel={tc("close")}
            onClose={() => setOpen(false)}
            open={open}
            side="bottom"
          >
            {picker}
          </Sheet>,
          document.body,
        )}
    </span>
  );
}
