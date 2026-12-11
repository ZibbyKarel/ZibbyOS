import { useState } from "react";
import type { DetailSaveState } from "./DetailLayout";

/** Structural equality of JSON-like values; an `undefined` property counts as absent. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const ka = Object.keys(ra).filter((k) => ra[k] !== undefined);
  const kb = Object.keys(rb).filter((k) => rb[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => same(ra[k], rb[k]));
}

/** `true` when two form snapshots differ (deep, JSON-like values). */
export function isDirty(a: unknown, b: unknown): boolean {
  return !same(a, b);
}

/**
 * The `DetailLayout` save indicator for an editor whose form isn't react-hook-form:
 * `current` is what Save would send right now, compared against the snapshot taken at
 * mount (the loaded entity, in the form's own shape) — so a pristine form is clean even
 * when the form reshapes the entity. `markSaved(sent)` after a successful save moves the
 * baseline to what was sent and shows "Saved" until the next edit.
 */
export function useDetailSaveState<T>(current: T, isPending: boolean) {
  const [baseline, setBaseline] = useState(current);
  const [saved, setSaved] = useState(false);
  const dirty = isDirty(current, baseline);
  const saveState: DetailSaveState | undefined = isPending
    ? "saving"
    : dirty
      ? "unsaved"
      : saved
        ? "saved"
        : undefined;
  const markSaved = (sent: T) => {
    setBaseline(sent);
    setSaved(true);
  };
  return { saveState, markSaved };
}
