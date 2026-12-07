"use client";

import { type ReactNode, useState } from "react";
import { useTranslations } from "next-intl";
import { Button, Dialog, TextInputField } from "@zibby/design-system";
import { useUpdateMachineConfigMutation } from "../mutations";
import { useMachineIdentityQuery } from "../queries";

export enum MachineNameDialogTestId {
  Input = "machine-name-input",
  Save = "machine-name-save",
}

/**
 * First-open gate (todo-38): while this instance has no name, ask for one. No
 * `onClose`, so there is no close button, Escape or backdrop dismiss — it goes away
 * only once the save succeeds and the refreshed identity carries the name.
 */
export function MachineNameDialog(): ReactNode {
  const { data: identity } = useMachineIdentityQuery();
  if (!identity || identity.name !== null) return null;
  return <NameForm hostname={identity.hostname} />;
}

function NameForm({ hostname }: { hostname: string }) {
  const t = useTranslations("machineName");
  const tc = useTranslations("common");
  const update = useUpdateMachineConfigMutation();
  const [name, setName] = useState(hostname);
  const trimmed = name.trim();

  return (
    <Dialog
      open
      actions={
        <Button
          data-testid={MachineNameDialogTestId.Save}
          disabled={!trimmed || update.isPending}
          intent="primary"
          loading={update.isPending}
          onClick={() => update.mutate({ body: { name: trimmed } })}
        >
          {t("save")}
        </Button>
      }
      description={t("description")}
      title={t("title")}
      width="sm"
    >
      <TextInputField
        autoFocus
        data-testid={MachineNameDialogTestId.Input}
        error={update.isError ? tc("mutationError") : undefined}
        label={t("label")}
        maxLength={64}
        onChange={(e) => setName(e.target.value)}
        value={name}
      />
    </Dialog>
  );
}
