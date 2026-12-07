"use client";

import type { KeyboardEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";

export enum InlineEditableTextTestId {
  Root = "inline-editable-text",
  Input = "inline-editable-text-input",
}

export interface InlineEditableTextProps {
  value: string;
  /**
   * Called with the trimmed value, only when it differs from `value.trim()`. Return
   * `false` (invalid input) or a Promise that rejects (failed save) to reopen the
   * editor with the typed text kept.
   */
  onSave: (next: string) => void | boolean | Promise<unknown>;
  ariaLabel: string;
  /** Muted text shown while `value` is empty (keeps the display clickable). */
  placeholder?: string;
  /** Edit in a `<textarea>`: Enter saves, Shift+Enter inserts a newline. */
  multiline?: boolean;
  mono?: boolean;
  /** An empty value reverts instead of saving. */
  required?: boolean;
  /** Locks editing via `aria-disabled` — the display stays focusable, so focus isn't lost. */
  disabled?: boolean;
  inputMode?: "text" | "numeric" | "decimal";
  /** Replaces the root test id; the input then gets `${testid}-input`. */
  "data-testid"?: string;
}

// Inherits the surrounding typography so a value edits "in place" (an <h1>, a <p>, a table cell).
// Family is set separately (inherit vs `font-mono`) so no two classes fight over one property.
const inherit =
  "[font-size:inherit] [font-weight:inherit] [line-height:inherit] [letter-spacing:inherit]";
const family = (mono?: boolean) => (mono ? "font-mono" : "[font-family:inherit]");

/**
 * A value that turns into an input on click. Saves on blur or Enter, Esc cancels.
 * Both the display (`<button>`) and the input are phrasing content, so it is valid
 * inside headings and paragraphs.
 */
export function InlineEditableText({
  value,
  onSave,
  ariaLabel,
  placeholder,
  multiline,
  mono,
  required,
  disabled,
  inputMode,
  "data-testid": testId,
}: InlineEditableTextProps) {
  const [draft, setDraft] = useState<string | null>(null);
  // Set once the edit is committed or cancelled, so the blur that follows the
  // input's unmount (after Enter / Esc) cannot save a second time.
  const doneRef = useRef(false);
  const refocusRef = useRef(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (draft === null && refocusRef.current) {
      refocusRef.current = false;
      buttonRef.current?.focus();
    }
  }, [draft]);

  function finish(commit: boolean, refocus = false) {
    if (doneRef.current || draft === null) return;
    doneRef.current = true;
    refocusRef.current = refocus;
    const typed = draft;
    const next = typed.trim();
    setDraft(null);
    if (!commit || (required && !next) || next === value.trim()) return;
    const reopen = () => {
      doneRef.current = false;
      refocusRef.current = false;
      setDraft(typed);
    };
    const result = onSave(next);
    if (result === false) reopen();
    else if (result instanceof Promise) result.catch(reopen);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      // Esc belongs to this editor, not to an outer overlay / panel handler.
      e.stopPropagation();
      finish(false, true);
    } else if (e.key === "Enter" && !(multiline && e.shiftKey)) {
      e.preventDefault();
      finish(true, true);
    }
  }

  if (draft !== null) {
    const field = {
      "aria-label": ariaLabel,
      autoFocus: true,
      className: cn(
        "field-sizing-content max-w-full min-w-[4ch] rounded-sm border border-line-2 bg-panel-2 px-[2px] align-baseline",
        multiline && "w-full resize-none",
        inherit,
        family(mono),
        "text-inherit",
        focusRing,
      ),
      "data-testid": testId ? `${testId}-input` : InlineEditableTextTestId.Input,
      inputMode,
      onBlur: () => finish(true),
      onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
      onKeyDown: handleKeyDown,
      value: draft,
    };
    return multiline ? <textarea {...field} rows={1} /> : <input {...field} type="text" />;
  }

  return (
    <button
      aria-disabled={disabled || undefined}
      aria-label={value ? `${ariaLabel}: ${value}` : ariaLabel}
      className={cn(
        "m-0 -mx-[2px] inline cursor-text rounded-sm border-0 bg-transparent px-[2px] text-left hover:bg-panel-2 aria-disabled:cursor-default aria-disabled:hover:bg-transparent",
        multiline && "whitespace-pre-wrap",
        inherit,
        family(mono),
        value ? "text-inherit" : "text-ink-3",
        focusRing,
      )}
      data-testid={testId ?? InlineEditableTextTestId.Root}
      onClick={() => {
        if (disabled) return;
        doneRef.current = false;
        setDraft(value);
      }}
      ref={buttonRef}
      type="button"
    >
      {value || placeholder}
    </button>
  );
}
