"use client";

import type { TodoItem } from "@zibby/contracts";
import {
  Button,
  Container,
  Kbd,
  MenuButton,
  PaperAdd,
  PaperLine,
  PaperSheet,
  Stack,
  type SubNavLinkComponent,
  TextLink,
  Typography,
} from "@zibby/design-system";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { type MouseEvent, useMemo, useState } from "react";
import { useNow } from "../../../hooks/useNow";
import { compactAgo } from "../../../utils/time";
import { useNewTask } from "../../tasks";
import { CommandLine, type ScopeKind } from "../../tasks/components/CommandLine/CommandLine";
import { useCreateTodoMutation, useDeleteTodoMutation } from "../../todo/mutations";
import { useTodoQuery } from "../../todo/queries";
import { todoTaskTitle } from "../../todo/todoTaskTitle";
import type { BridgeWidgetProps } from "./registry";
import { useWidgetReport } from "./useWidgetReport";

export enum TodoWidgetTestId {
  Add = "todo-widget-add",
  OpenInSlack = "todo-widget-open-slack",
  Sources = "todo-widget-sources",
  Implement = "todo-widget-implement",
  Delete = "todo-widget-delete",
  HandledTask = "todo-widget-handled-task",
}

/** `#` offers the same scope kinds as the chat composer. */
const TODO_SCOPE_KINDS: readonly ScopeKind[] = ["company", "team", "project"];

type TodoSource = NonNullable<TodoItem["sources"]>[number];

const openDetached = (url: string) => window.open(url, "_blank", "noopener,noreferrer");

/** Author · channel · time of a source message; the shortened URL when none of them is known. */
function sourceLabel(s: TodoSource, locale: string): string {
  const when = s.at
    ? new Date(s.at).toLocaleString(locale, {
        day: "numeric",
        month: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : undefined;
  const label = [s.author, s.channel, when].filter(Boolean).join(" · ");
  if (label) return label;
  try {
    const u = new URL(s.url);
    const short = u.hostname + u.pathname;
    return short.length > 40 ? `${short.slice(0, 39)}…` : short;
  } catch {
    return s.url;
  }
}

/**
 * TODO: the operator's quick notes (`/api/todo`) — rows (oldest first); the header `+` toggle
 * shows a chat-style composer below them (`@` agents/workflows/departments, `#` company/team/project, `/` skills). The mention
 * tokens stay in the note's text. Implement opens the new-task sheet prefilled; the task created
 * there marks the note handled server-side, so it stays as a checked row linking that task.
 */
export function TodoWidget({ widget, onEmptyChange, onCountChange }: BridgeWidgetProps) {
  const t = useTranslations("bridge.widgets.todo");
  const locale = useLocale();
  const now = useNow(60_000);
  const { open: openNewTask } = useNewTask();
  const query = useTodoQuery();
  const create = useCreateTodoMutation();
  const remove = useDeleteTodoMutation();
  // Bumped on a SUCCESSFUL add to remount (clear) the composer; a failed POST keeps the text.
  const [composerKey, setComposerKey] = useState(0);

  const items = useMemo(() => query.data?.items ?? [], [query.data]);
  const loading = query.isPending;
  const count = loading ? undefined : items.filter((i) => !i.handled).length;
  // `failed`: the inline add row is always there, so the widget must never collapse as empty.
  useWidgetReport({ loading, count, you: 0, failed: true }, { onEmptyChange, onCountChange });

  const implement = (e: MouseEvent, item: TodoItem) => {
    e.stopPropagation();
    openNewTask({ text: item.text, title: todoTaskTitle(item.text), todo: item.id });
  };

  return (
    <PaperSheet>
      {!loading && items.length === 0 ? (
        <Container grow padding={["0", "0", "0", "700"]}>
          <Typography type="note" variant="tertiary">
            {t("emptyPaper")}
          </Typography>
        </Container>
      ) : null}
      {items.map((item) => (
        <PaperLine
          action={
            <>
              {item.handled ? null : (
                <Button
                  aria-label={t("implementLabel", { name: item.text })}
                  data-testid={TodoWidgetTestId.Implement}
                  icon="play"
                  intent="ghost"
                  onClick={(e) => implement(e, item)}
                  size="sm"
                />
              )}
              <Button
                aria-label={t("deleteLabel", { name: item.text })}
                data-testid={TodoWidgetTestId.Delete}
                icon="trash"
                intent="ghost"
                onClick={(e) => {
                  e.stopPropagation();
                  remove.mutate({ params: { id: item.id } });
                }}
                size="sm"
              />
            </>
          }
          checkLabel={t(item.handled ? "handledLabel" : "doneLabel", { name: item.text })}
          checked={Boolean(item.handled)}
          key={item.id}
          meta={
            <>
              {item.handled ? (
                <TextLink
                  data-testid={TodoWidgetTestId.HandledTask}
                  href={`/work/tasks/${item.handled.taskId}`}
                  linkComponent={Link as SubNavLinkComponent}
                >
                  <Typography as="span" type="micro">
                    {t("handledTask")}
                  </Typography>
                </TextLink>
              ) : null}
              <Typography mono type="micro">
                {compactAgo(item.createdAt, now)}
              </Typography>
              {(() => {
                const sources = item.sources ?? (item.sourceUrl ? [{ url: item.sourceUrl }] : []);
                const [first] = sources;
                if (!first) return null;
                if (sources.length === 1)
                  return (
                    <Button
                      aria-label={t("openInSlack")}
                      data-testid={TodoWidgetTestId.OpenInSlack}
                      icon="chat"
                      intent="ghost"
                      onClick={(e) => {
                        e.stopPropagation();
                        // DS Button has no link rendering; noopener keeps the new tab detached.
                        openDetached(first.url);
                      }}
                      size="sm"
                    />
                  );
                return (
                  <MenuButton
                    ariaLabel={t("openSources", { count: sources.length })}
                    items={sources.map((src) => ({
                      id: src.url,
                      label: sourceLabel(src, locale),
                      onSelect: () => openDetached(src.url),
                    }))}
                    renderTrigger={(triggerProps) => (
                      <Button
                        {...triggerProps}
                        data-testid={TodoWidgetTestId.Sources}
                        icon="chat"
                        intent="ghost"
                        size="sm"
                      />
                    )}
                  />
                );
              })()}
            </>
          }
          onCheck={() => remove.mutate({ params: { id: item.id } })}
          rowKey={`${widget.id}:${item.id}`}
          text={item.text}
        />
      ))}
      <PaperAdd>
        {/* autoFocus off: a board widget must not grab focus (and scroll the board) on load. */}
        <Container grow minW0>
          <CommandLine
            allowSkillMentions
            bareFrame
            frameless
            hideLabel
            inline
            multipleTargets
            autoFocus={false}
            chrome={false}
            key={composerKey}
            label={t("input")}
            // One TODO row tall; grows with the text up to 3 lines, then scrolls.
            maxRows={3}
            onSubmit={(text) => {
              const trimmed = text.trim();
              if (trimmed && !create.isPending)
                create.mutate(
                  { body: { text: trimmed } },
                  { onSuccess: () => setComposerKey((k) => k + 1) },
                );
            }}
            placeholder={t("placeholder")}
            renderTrailing={({ canSubmit, submit }) => (
              <Stack align="center" direction="row" gap="100">
                {["@", "#", "/"].map((k) => (
                  <Kbd key={k}>{k}</Kbd>
                ))}
                <Button
                  aria-label={t("add")}
                  data-testid={TodoWidgetTestId.Add}
                  disabled={!canSubmit || create.isPending}
                  icon="arrow"
                  intent="secondary"
                  onClick={submit}
                  size="sm"
                />
              </Stack>
            )}
            resetOnSubmit={false}
            scopeKinds={TODO_SCOPE_KINDS}
            showAttach={false}
          />
        </Container>
      </PaperAdd>
    </PaperSheet>
  );
}
