"use client";

import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { NewTaskPreset } from "./components/NewTaskForm";
import { NewTaskSheet } from "./components/NewTaskSheet";

/** Plain single-key shortcut that opens the new-task sheet from anywhere. */
export const NEW_TASK_SHORTCUT = "n";

interface TaskStore {
  /** Whether the new-task sheet is showing. */
  isOpen: boolean;
  /**
   * Open the new-task sheet, optionally pre-filled (see {@link NewTaskPreset}): a seed `text`
   * (an external trigger fills the one field, then the operator confirms the inferred plan behind
   * the same gate), a `target` (e.g. "Run workflow" pre-chooses a workflow; classification still
   * runs and the operator can change it), a prior run's `context` ("Continue in a new task"), and
   * the page-form extras (`title`, `projectId`, `entry`, `issue`, `todo`).
   */
  open: (preset?: NewTaskPreset) => void;
  close: () => void;
}

const TaskContext = createContext<TaskStore | null>(null);

/**
 * Owns the new-task sheet's open state and a global `N` shortcut (ignored while
 * typing), and mounts the dialog as an overlay above the HUD. Mount once, high in
 * the client tree (see {@link AppShell}).
 */
export function NewTaskProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const [preset, setPreset] = useState<NewTaskPreset | undefined>(undefined);
  // Bumped per open so re-opening with a new preset re-seeds the form (it initialises from the
  // preset on mount).
  const [openCount, setOpenCount] = useState(0);
  const open = useCallback((next?: NewTaskPreset) => {
    setPreset(next);
    setOpenCount((n) => n + 1);
    setIsOpen(true);
  }, []);
  const close = useCallback(() => {
    setIsOpen(false);
    setPreset(undefined);
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Option+N / Alt+N works from anywhere, inputs included (a modifier chord like ⌘K). It
      // matches `e.code`, not `e.key`: on macOS Option+N is a dead key, and `preventDefault`
      // keeps that tilde out of a focused field.
      if (e.altKey && !e.metaKey && !e.ctrlKey && e.code === "KeyN") {
        e.preventDefault();
        open();
        return;
      }
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || target?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() === NEW_TASK_SHORTCUT) {
        e.preventDefault();
        // The keyboard entry opens a blank composer (no preset).
        setPreset(undefined);
        setOpenCount((n) => n + 1);
        setIsOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open]);

  const value = useMemo<TaskStore>(() => ({ isOpen, open, close }), [isOpen, open, close]);

  return (
    <TaskContext.Provider value={value}>
      {children}
      {isOpen && <NewTaskSheet key={openCount} onClose={close} preset={preset} />}
    </TaskContext.Provider>
  );
}

export function useNewTask(): TaskStore {
  const ctx = useContext(TaskContext);
  if (!ctx) throw new Error("useNewTask must be used within NewTaskProvider");
  return ctx;
}
