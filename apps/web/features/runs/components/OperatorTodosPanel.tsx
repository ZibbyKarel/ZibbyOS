"use client";

import type { OperatorTodos } from "@zibby/contracts";
import { Alert, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";

export enum OperatorTodosPanelTestId {
  Root = "operator-todos",
  Item = "operator-todos-item",
}

export interface OperatorTodosPanelProps {
  todos: OperatorTodos | undefined;
}

/** "What is left for you": the manual items a workflow run lifted from its newest phase artifact. */
export function OperatorTodosPanel({ todos }: OperatorTodosPanelProps) {
  const t = useTranslations("runs.operatorTodos");
  if (!todos?.items.length) return null;
  return (
    <Alert
      data-testid={OperatorTodosPanelTestId.Root}
      severity="warn"
      title={t("title", { count: todos.items.length, artifact: todos.artifact })}
    >
      <Stack as="ul" gap="50">
        {todos.items.map((item, i) => (
          <li data-testid={OperatorTodosPanelTestId.Item} key={i}>
            <Typography type="text">• {item}</Typography>
          </li>
        ))}
      </Stack>
    </Alert>
  );
}
