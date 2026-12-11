"use client";

import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Button, Panel, Tag, Typography } from "@zibby/design-system";
import { DetailLayout } from "../../components/DetailLayout/DetailLayout";
import {
  RegistryConnectedPanel,
  RegistryOriginPanel,
  RegistryUsagePanel,
} from "../registries/components/RegistryDetailSide";
import { useUndoableDelete } from "../../components/Toaster/undoableDelete";
import type { CommandWithUsage } from "@zibby/contracts";
import { useFormControls, zodResolver } from "@zibby/forms";
import { z } from "zod";
import { QueryError } from "../../components/LoadError/QueryError";
import { QueryLoading } from "../../components/LoadingState/QueryLoading";
import { parseTools } from "./components/AddCommandModal/AddCommandModal";
import { CommandFormFields, type CommandFormValues } from "./components/CommandFormFields";
import { useDeleteCommandMutation, useUpdateCommandMutation } from "./mutations";
import { getCommandsQueryKey, useCommandQuery } from "./queries";

export enum CommandDetailScreenTestId {
  Save = "command-detail-save",
  Delete = "command-detail-delete",
}

const schema = z.object({
  id: z.string(),
  description: z.string(),
  argumentHint: z.string(),
  allowedTools: z.string(),
  model: z.string(),
  disableModelInvocation: z.boolean(),
  enabled: z.boolean(),
  instructions: z.string().min(1),
});

export interface CommandDetailScreenProps {
  commandId: string;
}

/**
 * The `/commands/:id` detail page (N4d, on the N4c agents template) — a tile
 * click NAVIGATES here, the page IS the edit surface (the same
 * {@link CommandFormFields} body the create dialog renders, with the `/<id>`
 * locked — it names the backing file) and Save/Delete sit top-right; delete is a
 * light delete: no dialog, back to the list with a 5 s "Undo" pill, the DELETE only sent when it expires.
 */
export function DetailScreen({ commandId }: CommandDetailScreenProps) {
  const query = useCommandQuery(commandId);
  if (query.isError) return <QueryError onRetry={() => void query.refetch()} />;
  if (query.isPending) return <QueryLoading />;
  if (!query.data) return null;
  // The form captures its defaults at mount — key by command so a different id remounts.
  return <CommandEditor command={query.data} key={query.data.id} />;
}

function CommandEditor({ command }: { command: CommandWithUsage }) {
  const tf = useTranslations("forms.command");
  const tk = useTranslations();
  const router = useRouter();
  const updateCommand = useUpdateCommandMutation();
  const deleteCommand = useDeleteCommandMutation();
  const removeWithUndo = useUndoableDelete();

  const { renderForm, submit, form } = useFormControls<CommandFormValues>({
    defaultValues: {
      id: command.id,
      description: command.description ?? "",
      argumentHint: command["argument-hint"] ?? "",
      allowedTools: (command["allowed-tools"] ?? []).join(", "),
      model: command.model ?? "",
      disableModelInvocation: command["disable-model-invocation"] ?? false,
      enabled: command.enabled,
      instructions: command.instructions,
    },
    resolver: zodResolver(schema),
    mode: "onChange",
    onSubmit: (values) => {
      updateCommand.mutate(
        {
          params: { id: command.id },
          body: {
            description: values.description.trim() || undefined,
            "argument-hint": values.argumentHint.trim() || undefined,
            "allowed-tools": parseTools(values.allowedTools),
            model: values.model.trim() || undefined,
            "disable-model-invocation": values.disableModelInvocation,
            enabled: values.enabled,
            instructions: values.instructions.trim() || tk("defaults.command"),
          },
        },
        // The saved values become the clean baseline, so "Unsaved" clears.
        { onSuccess: () => form.reset(values) },
      );
    },
  });

  const canSave = form.formState.isValid && !updateCommand.isPending;
  const saveState = updateCommand.isPending
    ? "saving"
    : form.formState.isDirty
      ? "unsaved"
      : updateCommand.isSuccess
        ? "saved"
        : undefined;

  const name = `/${command.id}`;

  return renderForm(
    <>
      <DetailLayout
        actions={
          <>
            <Button
              data-testid={CommandDetailScreenTestId.Delete}
              icon="trash"
              intent="danger"
              onClick={() => {
                removeWithUndo({
                  id: command.id,
                  listKey: getCommandsQueryKey(),
                  message: tk("common.deletedUndo", { name }),
                  commit: () =>
                    deleteCommand.mutateAsync({
                      params: { id: command.id },
                      fetchOptions: { keepalive: true },
                    }),
                });
                router.push("/system/registries/commands");
              }}
              size="sm"
            >
              {tk("common.delete")}
            </Button>
            <Button
              data-testid={CommandDetailScreenTestId.Save}
              disabled={!canSave}
              icon="check"
              intent="primary"
              loading={updateCommand.isPending}
              onClick={() => void submit()}
              size="sm"
            >
              {tk("common.save")}
            </Button>
          </>
        }
        breadcrumb={[
          { label: tk("registries.title"), href: "/system/registries/commands" as Route },
          { label: name },
        ]}
        description={command.description}
        eyebrow={tk("registries.detail.eyebrowCommand")}
        icon="terminal"
        saveState={saveState}
        side={
          <>
            <RegistryUsagePanel kind="commands" usage={command.usage} />
            <RegistryConnectedPanel id={command.id} kind="commands" />
            <RegistryOriginPanel
              rows={[
                { label: tk("registries.detail.identifier"), value: command.id, mono: true },
                { label: tk("registries.detail.file"), value: `${command.id}.md`, mono: true },
              ]}
            />
          </>
        }
        tags={
          <>
            {command["argument-hint"] ? <Tag mono>{command["argument-hint"]}</Tag> : null}
            <Tag mono>{`${command.id}.md`}</Tag>
          </>
        }
        title={
          <Typography mono as="span" type="h2">
            {name}
          </Typography>
        }
      >
        <Panel header={tf("editTitle")} padding="200">
          <CommandFormFields idLocked />
        </Panel>
      </DetailLayout>
    </>,
  );
}
