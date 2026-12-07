"use client";

import {
  Button,
  Container,
  Dialog,
  IconTile,
  RadioCard,
  RadioCardGroup,
  SettingsPanel,
  Stack,
  TextAreaField,
  TextInputField,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { ChatPersona, CustomPersona, SystemConfig } from "@zibby/contracts";
import { useSetSystemConfigMutation, useSystemConfigQuery } from "../../system";
import { useSettingsReadOnly } from "../draft/SettingsDraftProvider";

/** The built-in personas offered, in display order. Labels/descriptions come from i18n. */
const PERSONAS: ChatPersona[] = ["jarvis", "concise", "formal"];

export enum ChatSectionTestId {
  Add = "chat-persona-add",
  Edit = "chat-persona-edit",
  Delete = "chat-persona-delete",
  Save = "chat-persona-save",
  ConfirmDelete = "chat-persona-confirm-delete",
}

/**
 * The chat personality picker. ZIBBY's conversational *tone* is operator-selectable
 * (JARVIS-like butler by default); only the tone changes — the answer/ask/act
 * governor is constant. Persisted on the file-backed {@link SystemConfig}
 * (`chatPersona`, plus the operator's own `customPersonas`) and read live by the chat
 * engine, so a change applies to the next conversation without a restart. Every change
 * applies instantly; the whole config document is PUT with the fresh server config
 * spread in, so runtime knobs aren't clobbered.
 */
export function ChatSection() {
  const { data: config } = useSystemConfigQuery();
  if (!config) return null;
  return <ChatEditor config={config} key={config.chatPersona} />;
}

function ChatEditor({ config }: { config: SystemConfig }) {
  const t = useTranslations("settings");
  const tc = useTranslations("common");
  const setConfig = useSetSystemConfigMutation();
  const readOnly = useSettingsReadOnly();
  const [persona, setPersona] = useState(config.chatPersona);
  const [editing, setEditing] = useState<CustomPersona | null>(null);
  const [deleting, setDeleting] = useState<CustomPersona | null>(null);
  const customs = config.customPersonas ?? [];

  const choose = (next: string) => {
    setPersona(next);
    setConfig.mutate({ body: { ...config, chatPersona: next } });
  };

  const save = (next: CustomPersona) => {
    const exists = customs.some((p) => p.id === next.id);
    const customPersonas = exists
      ? customs.map((p) => (p.id === next.id ? next : p))
      : [...customs, next];
    setConfig.mutate({ body: { ...config, customPersonas } });
    setEditing(null);
  };

  const remove = (gone: CustomPersona) => {
    const chatPersona = persona === gone.id ? "jarvis" : persona;
    setPersona(chatPersona);
    setConfig.mutate({
      body: { ...config, chatPersona, customPersonas: customs.filter((p) => p.id !== gone.id) },
    });
    setDeleting(null);
  };

  return (
    <SettingsPanel description={t("chat.panelHint")} id="persona" title={t("chat.title")}>
      <Container padding="200">
        <Stack gap="150">
          <RadioCardGroup ariaLabel={t("chat.title")}>
            {PERSONAS.map((p) => (
              <RadioCard
                checked={persona === p}
                disabled={readOnly}
                hint={t(`chat.personaDesc.${p}`)}
                key={p}
                label={t(`chat.persona.${p}`)}
                media={<IconTile>{t(`chat.persona.${p}`).charAt(0)}</IconTile>}
                onSelect={() => choose(p)}
              />
            ))}
            {customs.map((p) => (
              <Stack gap="50" key={p.id}>
                <RadioCard
                  checked={persona === p.id}
                  disabled={readOnly}
                  hint={t("chat.persona.custom")}
                  label={p.name}
                  media={<IconTile>{p.name.charAt(0)}</IconTile>}
                  onSelect={() => choose(p.id)}
                />
                <Stack direction="row" gap="50">
                  <Button
                    aria-label={`${t("chat.persona.edit")} ${p.name}`}
                    data-testid={ChatSectionTestId.Edit}
                    disabled={readOnly}
                    icon="edit"
                    intent="ghost"
                    onClick={() => setEditing(p)}
                    size="sm"
                  >
                    {t("chat.persona.edit")}
                  </Button>
                  <Button
                    aria-label={`${t("chat.persona.delete")} ${p.name}`}
                    data-testid={ChatSectionTestId.Delete}
                    disabled={readOnly}
                    icon="trash"
                    intent="ghost"
                    onClick={() => setDeleting(p)}
                    size="sm"
                  >
                    {t("chat.persona.delete")}
                  </Button>
                </Stack>
              </Stack>
            ))}
          </RadioCardGroup>
          <Stack direction="row">
            <Button
              data-testid={ChatSectionTestId.Add}
              disabled={readOnly || customs.length >= 20}
              icon="plus"
              intent="secondary"
              onClick={() =>
                setEditing({ id: `custom-${Date.now().toString(36)}`, name: "", prompt: "" })
              }
              size="sm"
            >
              {t("chat.persona.add")}
            </Button>
          </Stack>
        </Stack>
      </Container>
      {editing && (
        <PersonaDialog
          cancelLabel={tc("cancel")}
          onClose={() => setEditing(null)}
          onSave={save}
          persona={editing}
          saveLabel={tc("save")}
        />
      )}
      <Dialog
        actions={
          <>
            <Button intent="secondary" onClick={() => setDeleting(null)} size="sm">
              {tc("cancel")}
            </Button>
            <Button
              data-testid={ChatSectionTestId.ConfirmDelete}
              intent="danger"
              onClick={() => deleting && remove(deleting)}
              size="sm"
            >
              {t("chat.persona.delete")}
            </Button>
          </>
        }
        onClose={() => setDeleting(null)}
        open={deleting !== null}
        title={deleting ? t("chat.persona.deleteConfirm", { name: deleting.name }) : undefined}
        width="sm"
      />
    </SettingsPanel>
  );
}

interface PersonaDialogProps {
  persona: CustomPersona;
  onSave: (persona: CustomPersona) => void;
  onClose: () => void;
  saveLabel: string;
  cancelLabel: string;
}

/** Create / edit one custom persona: a name and the tone prompt. */
function PersonaDialog({ persona, onSave, onClose, saveLabel, cancelLabel }: PersonaDialogProps) {
  const t = useTranslations("settings");
  const [name, setName] = useState(persona.name);
  const [prompt, setPrompt] = useState(persona.prompt);
  const valid = name.trim() !== "" && prompt.trim() !== "";

  return (
    <Dialog
      open
      actions={
        <>
          <Button intent="secondary" onClick={onClose} size="sm">
            {cancelLabel}
          </Button>
          <Button
            data-testid={ChatSectionTestId.Save}
            disabled={!valid}
            intent="primary"
            onClick={() => onSave({ id: persona.id, name: name.trim(), prompt: prompt.trim() })}
            size="sm"
          >
            {saveLabel}
          </Button>
        </>
      }
      onClose={onClose}
      title={persona.name ? t("chat.persona.edit") : t("chat.persona.add")}
      width="lg"
    >
      <Stack gap="100">
        <TextInputField
          label={t("chat.persona.nameLabel")}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
          value={name}
        />
        <TextAreaField
          label={t("chat.persona.promptLabel")}
          maxLength={4000}
          onChange={(e) => setPrompt(e.target.value)}
          rows={8}
          value={prompt}
        />
      </Stack>
    </Dialog>
  );
}
