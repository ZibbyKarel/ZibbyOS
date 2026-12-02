"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { Button, ChatDock, Container, Dropdown, MarkdownEditor, Stack } from "@zibby/design-system";
import { toastBus } from "../../../components/Toaster/toastBus";
import { useIsPhone } from "../../../hooks/useIsPhone";
import { slug } from "../../../utils/slug";
import { VoiceStatusStrip, VoiceToggleButton, useVoiceMode } from "../../chat";
import { useCreateTeamKbNoteMutation, useTeamsQuery } from "../../teams";
import { useCreateNoteMutation } from "../mutations";

export enum NoteDockTestId {
  Target = "note-dock-target",
  Save = "note-dock-save",
}

/** Save target for the personal vault; team ids are slugs, so "@" never collides. */
export const NOTE_TARGET_VAULT = "@vault";

const TITLE_MAX = 80;

/** First non-blank line, leading `#`s / whitespace stripped, capped at 80 chars; "" if none. */
export function noteTitle(markdown: string): string {
  const line = markdown.split("\n").find((l) => l.trim()) ?? "";
  return line
    .replace(/^[\s#]+/, "")
    .slice(0, TITLE_MAX)
    .trim();
}

/** Appends dictated text to the draft with a single joining space. */
export function appendDictation(body: string, text: string): string {
  return body.trim() ? `${body.trimEnd()} ${text}` : text;
}

// One note draft for the whole app: the floating NoteDock and the chat overlay's panel edit the same
// text (module store, survives close/unmount; cleared on save).
// ponytail: module-level singleton, move to a context if per-tree isolation is ever needed.
let draft = { body: "", target: NOTE_TARGET_VAULT };
const draftListeners = new Set<() => void>();
const setDraft = (patch: Partial<typeof draft>) => {
  draft = { ...draft, ...patch };
  draftListeners.forEach((l) => l());
};
/** Test seam: drop the shared draft. */
export const resetNoteDraft = () => setDraft({ body: "", target: NOTE_TARGET_VAULT });
const subscribeDraft = (l: () => void) => {
  draftListeners.add(l);
  return () => void draftListeners.delete(l);
};
const getDraft = () => draft;

/** The note draft + save logic shared by the floating {@link NoteDock} and the overlay's side panel. */
export function useNoteDraft(onSaved: () => void) {
  const t = useTranslations("memory");
  const { data: teams } = useTeamsQuery();
  const createNote = useCreateNoteMutation();
  const createKbNote = useCreateTeamKbNoteMutation();
  const { body, target } = useSyncExternalStore(subscribeDraft, getDraft, getDraft);
  const setBody = (next: string | ((prev: string) => string)) =>
    setDraft({ body: typeof next === "function" ? next(draft.body) : next });
  const setTarget = (next: string) => setDraft({ target: next });

  const options = [
    { value: NOTE_TARGET_VAULT, label: t("noteDock.vault") },
    ...(teams ?? [])
      .filter((team) => team.knowledgeBase)
      .map((team) => ({ value: team.id, label: team.name })),
  ];
  const pending = createNote.isPending || createKbNote.isPending;

  const save = () => {
    const title = noteTitle(body) || t("noteDock.untitled");
    const callbacks = {
      onSuccess: () => {
        setDraft({ body: "" });
        toastBus.emit({ severity: "ok", message: t("noteDock.saved") });
        onSaved();
      },
    };
    const dest = options.some((o) => o.value === target) ? target : NOTE_TARGET_VAULT;
    if (dest === NOTE_TARGET_VAULT) {
      const id = `${slug(title, { fallback: "note", maxLength: 100 })}-${Date.now().toString(36)}`;
      createNote.mutate({ body: { id, title, body } }, callbacks);
    } else {
      createKbNote.mutate({ params: { id: dest }, body: { title, body } }, callbacks);
    }
  };
  return { body, setBody, target, setTarget, options, pending, save };
}

export interface NoteDockProps {
  open: boolean;
  onClose: () => void;
}

/**
 * A markdown note window (DS `ChatDock` frame) with dictation. Stays mounted and returns
 * `null` when closed so the draft survives Esc/close; saves to the vault or a team KB.
 */
export function NoteDock({ open, onClose }: NoteDockProps) {
  const t = useTranslations("memory");
  const phone = useIsPhone();
  const { body, setBody, target, setTarget, options, pending, save } = useNoteDraft(onClose);

  const voice = useVoiceMode({
    onFinal: (text) => setBody((b) => appendDictation(b, text)),
  });
  const voiceOff = voice.off;
  useEffect(() => {
    if (!open) voiceOff();
  }, [open, voiceOff]);

  if (!open) return null;

  const composer = (
    <Stack align="stretch" direction="col" gap="100">
      {voice.active && (
        <VoiceStatusStrip
          interim=""
          listening={voice.listening}
          transcribing={voice.transcribing}
        />
      )}
      <Stack align="center" direction="row" gap="100" justify="between">
        {voice.supported ? (
          <VoiceToggleButton prominent active={voice.active} onToggle={voice.toggle} />
        ) : (
          <Container />
        )}
        <Button
          data-testid={NoteDockTestId.Save}
          disabled={!body.trim() || pending}
          intent="primary"
          loading={pending}
          onClick={save}
          size="sm"
        >
          {t("noteDock.save")}
        </Button>
      </Stack>
    </Stack>
  );

  return (
    <ChatDock
      open
      closeLabel={t("noteDock.close")}
      compact={phone}
      composer={composer}
      headerStart={
        <Container data-testid={NoteDockTestId.Target}>
          <Dropdown
            aria-label={t("noteDock.target")}
            onChange={setTarget}
            options={options}
            size="sm"
            value={target}
            variant="inline"
          />
        </Container>
      }
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      transcript={
        <MarkdownEditor
          fill
          ariaLabel={t("noteDock.editorLabel")}
          onChange={setBody}
          placeholder={t("noteDock.placeholder")}
          readOnly={!!voice.interim}
          value={voice.interim ? appendDictation(body, voice.interim) : body}
        />
      }
    />
  );
}

export enum NotePanelTestId {
  Root = "note-panel",
}

/** The same note editor without the floating frame or dictation — hosted in the chat overlay's side slot. */
export function NotePanel({ onClose }: { onClose: () => void }) {
  const t = useTranslations("memory");
  const { body, setBody, target, setTarget, options, pending, save } = useNoteDraft(onClose);
  return (
    <Stack fill data-testid={NotePanelTestId.Root} direction="col" gap="100">
      <Container data-testid={NoteDockTestId.Target}>
        <Dropdown
          aria-label={t("noteDock.target")}
          onChange={setTarget}
          options={options}
          size="sm"
          value={target}
          variant="inline"
        />
      </Container>
      <Container grow minHeight="0">
        <MarkdownEditor
          fill
          ariaLabel={t("noteDock.editorLabel")}
          onChange={setBody}
          placeholder={t("noteDock.placeholder")}
          value={body}
        />
      </Container>
      <Stack align="center" direction="row" justify="end">
        <Button
          data-testid={NoteDockTestId.Save}
          disabled={!body.trim() || pending}
          intent="primary"
          loading={pending}
          onClick={save}
          size="sm"
        >
          {t("noteDock.save")}
        </Button>
      </Stack>
    </Stack>
  );
}
