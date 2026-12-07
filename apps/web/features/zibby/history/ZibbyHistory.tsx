"use client";

import { ZibbyHistoryPanel } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import type { ZibbyConversations } from "../conversations";

export interface ZibbyHistoryProps {
  conversations: ZibbyConversations;
  onClose: () => void;
  /** Render the collapsed 56 px strip; `onExpand` brings the full list back. */
  collapsed?: boolean;
  onExpand?: () => void;
}

/**
 * The overlay's left history panel wired to {@link ZibbyConversations}: grouped (Today /
 * Yesterday / This week / Older), full-text search with highlighting, open, rename (pen or
 * double-click), delete (soft, with the undo toast) and "New conversation". Rows carry the
 * session status (running / waiting / done / error), the elapsed time and a Stop button while
 * running. Sessions run in parallel, so opening another conversation is never blocked; only
 * deleting the active conversation is ignored while its turn is in flight.
 */
export function ZibbyHistory({ conversations, onClose, collapsed, onExpand }: ZibbyHistoryProps) {
  const t = useTranslations("zibby");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const { busy, activeId, query } = conversations;
  const groups = useMemo(
    () =>
      conversations.groups.map((group) => ({
        label: group.label,
        items: group.items.map(({ project, ...item }) => ({
          ...item,
          ...(item.status === "running" ? { deleteBlocked: true } : {}),
          ...(item.status ? { statusLabel: t(`history.status.${item.status}`) } : {}),
          ...(project ? { meta: project } : {}),
        })),
      })),
    [conversations.groups, t],
  );

  return (
    <ZibbyHistoryPanel
      clearSearchLabel={t("history.clearSearch")}
      closeLabel={t("history.close")}
      collapsed={collapsed}
      count={conversations.count}
      deleteBlockedLabel={(title) => t("history.deleteRunning", { title })}
      deleteLabel={(title) => t("history.delete", { title })}
      emptyLabel={query.trim() ? t("history.noMatch", { query: query.trim() }) : t("history.empty")}
      expandLabel={t("history.expand")}
      footer={t("history.footer")}
      groups={groups}
      newLabel={t("history.new")}
      onClose={onClose}
      onDelete={(id) => {
        if (busy && id === activeId) return;
        // A running session must be stopped first, or its no-timeout turn becomes unstoppable.
        if (groups.some((g) => g.items.some((i) => i.id === id && i.status === "running"))) return;
        conversations.remove(id);
      }}
      onExpand={onExpand}
      onNew={conversations.startNew}
      onOpen={conversations.open}
      onQueryChange={conversations.setQuery}
      onRename={conversations.rename}
      onRenamingIdChange={setRenamingId}
      onStop={conversations.stop}
      query={query}
      renameInputLabel={t("history.renameInput")}
      renameLabel={(title) => t("history.rename", { title })}
      renamingId={renamingId}
      searchLabel={t("history.searchLabel")}
      searchPlaceholder={t("history.searchPlaceholder")}
      stopLabel={(title) => t("history.stop", { title })}
      title={t("history.title")}
    />
  );
}
