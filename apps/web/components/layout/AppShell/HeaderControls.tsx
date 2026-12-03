"use client";

import { type ReactNode, useState } from "react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { HeaderIconButton, HeaderNewButton, Icon, MenuButton } from "@zibby/design-system";
import { useOptionalChat } from "../../../features/chat/ChatContext";
import { NewGoalSheet } from "../../../features/goals/components/NewGoalSheet";
import { useNewTask } from "../../../features/tasks";
import { useIsPhone } from "../../../hooks/useIsPhone";
import { SECTIONS } from "../../../state/config";
import { useThemeToggle } from "../ThemeToggle/ThemeToggle";
import { NavLink } from "./NavLink";

const SYSTEM_HREF = SECTIONS.find((s) => s.id === "system")?.href ?? "/system/settings/general";
const ABOUT_HREF = "/system/settings/status" as Route;

/** "+ New" (zone B; icon-only "+" on the phone): a menu of the create actions — a new task and a
 *  new goal and a new note (all floating windows). */
export function NewMenu({
  iconOnly = false,
  onNewNote,
}: {
  iconOnly?: boolean;
  onNewNote: () => void;
}) {
  const t = useTranslations("shell");
  const { open: openNewTask } = useNewTask();
  const [goalOpen, setGoalOpen] = useState(false);
  const chat = useOptionalChat();
  const phone = useIsPhone();
  const items = [
    {
      id: "new-task",
      label: t("newTask"),
      icon: "plus" as const,
      trailing: t("newTaskKbd"),
      onSelect: () => openNewTask(),
    },
    {
      id: "new-goal",
      label: t("newGoal"),
      icon: "compass" as const,
      // With the chat overlay open (desktop) the goal form docks in its side slot, like the note.
      onSelect: () =>
        chat?.dockOpen && !phone ? chat.openCompose({ kind: "goal" }) : setGoalOpen(true),
    },
    { id: "new-note", label: t("newNote"), icon: "edit" as const, onSelect: onNewNote },
  ];
  return (
    <>
      <MenuButton
        ariaLabel={t("newMenuAria")}
        items={items}
        renderTrigger={(props) => (
          <HeaderNewButton
            {...props}
            aria-label={t("newMenuAria")}
            label={iconOnly ? undefined : t("newMenu")}
          />
        )}
      />
      {goalOpen && <NewGoalSheet onClose={() => setGoalOpen(false)} />}
    </>
  );
}

/** Zone C, last: gear → theme switch + link to Settings. */
export function PreferencesMenu(): ReactNode {
  const t = useTranslations("shell");
  const theme = useThemeToggle();
  return (
    <MenuButton
      ariaLabel={t("preferences")}
      items={[
        { id: "theme", label: theme.label, icon: theme.icon, onSelect: theme.toggle },
        { id: "divider", divider: true },
        { id: "settings", label: t("settings"), icon: "gear", href: SYSTEM_HREF },
        { id: "about", label: t("about"), icon: "pulse", href: ABOUT_HREF },
      ]}
      linkComponent={NavLink}
      renderTrigger={(props) => (
        <HeaderIconButton {...props} aria-label={t("preferences")}>
          <Icon name="gear" size="md" />
        </HeaderIconButton>
      )}
    />
  );
}
