import { z } from "zod";

/** The most notes the TODO list holds; a POST past it is a 409. */
export const TODO_MAX_ITEMS = 200;

/** Longest note text. */
export const TODO_TEXT_MAX = 2000;

/** Most origin links one (merged) note keeps. */
export const TODO_MAX_SOURCES = 20;

/** How long a note turned into a task stays listed, checked, before it is pruned. */
export const TODO_HANDLED_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** One place a note came from (e.g. a Slack message); server-set, never in the create body. */
export const TodoSourceSchema = z.object({
  url: z.url(),
  author: z.string().trim().min(1).max(200).optional(),
  channel: z.string().trim().min(1).max(200).optional(),
  at: z.iso.datetime().optional(),
});
export type TodoSource = z.infer<typeof TodoSourceSchema>;

const TodoTextSchema = z.string().trim().min(1).max(TODO_TEXT_MAX);

/**
 * One quick note in the Bridge TODO widget. The `text` carries the same
 * `@Name` / `#Name` / `/Name` mention tokens the chat composer writes.
 */
export const TodoItemSchema = z.object({
  id: z.string().min(1),
  text: TodoTextSchema,
  createdAt: z.iso.datetime(),
  /** Legacy single origin link: read-only, never written (new notes use `sources`). */
  sourceUrl: z.url().optional(),
  /** Every place this (possibly merged) note came from; server-set. */
  sources: z.array(TodoSourceSchema).max(TODO_MAX_SOURCES).optional(),
  /** Server-set: a task was created from this note (the note stays as a trace). */
  handled: z.object({ taskId: z.string().min(1), at: z.iso.datetime() }).optional(),
});
export type TodoItem = z.infer<typeof TodoItemSchema>;

export const TodoListSchema = z.object({ items: z.array(TodoItemSchema) });
export type TodoList = z.infer<typeof TodoListSchema>;

export const CreateTodoBodySchema = z.strictObject({ text: TodoTextSchema });
export type CreateTodoBody = z.infer<typeof CreateTodoBodySchema>;

/**
 * One item of a PROJECT's backlog (`<vault>/projects/<id>/TODO.md`, managed by the zibby:todo
 * skill) — distinct from the quick notes above. `number` is the positional `N.` of the line.
 */
export const ProjectTodoItemSchema = z.object({
  number: z.number().int().min(1),
  text: z.string(),
  done: z.boolean(),
});
export type ProjectTodoItem = z.infer<typeof ProjectTodoItemSchema>;

/** A task's pointer to the project TODO line it was played from. */
export const ProjectTodoRefSchema = z.strictObject({
  projectId: z.string().min(1),
  number: z.number().int().min(1),
});
export type ProjectTodoRef = z.infer<typeof ProjectTodoRefSchema>;

export const ProjectTodoListSchema = z.object({ items: z.array(ProjectTodoItemSchema) });
export type ProjectTodoList = z.infer<typeof ProjectTodoListSchema>;

export const SetProjectTodoDoneBodySchema = z.strictObject({ done: z.boolean() });
export type SetProjectTodoDoneBody = z.infer<typeof SetProjectTodoDoneBodySchema>;
