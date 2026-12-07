"use client";

import type { ChangeEvent, ReactNode } from "react";
import { useRef } from "react";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import { Button } from "../Button/Button";
import { IconTile } from "../IconTile/IconTile";

export enum LogoUploadTestId {
  Root = "logo-upload-root",
  Change = "logo-upload-change",
  Input = "logo-upload-input",
  Remove = "logo-upload-remove",
}

export type LogoUploadRadius = "sm" | "lg" | "logo" | "full";

const radiusClass: Record<LogoUploadRadius, string> = {
  sm: "rounded-sm",
  lg: "rounded-lg",
  logo: "rounded-[28px]",
  full: "rounded-full",
};

export interface LogoUploadProps {
  /** Current logo (data URI / path); the `fallback` shows when absent or broken. */
  src?: string;
  alt?: string;
  /** Placeholder shown without a logo — e.g. the entity's initials. Ignored with `children`. */
  fallback?: ReactNode;
  /**
   * Any mark to wrap with the change overlay (the page's own logo / icon tile),
   * rendered instead of the 96px tile. Remove then becomes an icon-only corner button.
   */
  children?: ReactNode;
  /** Overlay corner radius — match the wrapped mark. Default `sm`. */
  radius?: LogoUploadRadius;
  /** Label of the hover overlay button, e.g. "Change logo". */
  changeLabel: string;
  /** Accessible name of the overlay when the visible label is too short alone (e.g. "Edit" → "Edit logo"). */
  changeAriaLabel?: string;
  /** Label of the remove action; the action only renders when `onRemove` is given and a logo exists. */
  removeLabel?: string;
  /** Comma-separated `accept` list of the file picker. */
  accept?: string;
  /** Called with the picked file (validation/reading is the caller's job). */
  onSelect: (file: File) => void;
  onRemove?: () => void;
}

/**
 * The editable logo of an entity: the current logo (or `fallback`) with a
 * "change" overlay revealed on hover and keyboard focus. The overlay is a real
 * labelled `<button>` that opens a hidden file picker, so it works by keyboard
 * and touch too (always visible to assistive tech, only the visuals fade).
 */
export function LogoUpload({
  src,
  alt,
  fallback,
  children,
  radius = "sm",
  changeLabel,
  changeAriaLabel,
  removeLabel,
  accept = "image/png,image/jpeg,image/webp,image/svg+xml",
  onSelect,
  onRemove,
}: LogoUploadProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  function handleChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Reset so picking the same file again still fires onChange.
    e.target.value = "";
    if (file) onSelect(file);
  }

  const canRemove = Boolean(src && onRemove && removeLabel);

  return (
    <div className="flex items-center gap-3" data-testid={LogoUploadTestId.Root}>
      <span className="group relative inline-grid">
        {children ?? (
          <IconTile alt={alt} size="xl" src={src} style={{ width: 96, height: 96 }} tone="neutral">
            <span className="text-[32px] font-semibold tracking-[-0.05em] text-ink">
              {fallback}
            </span>
          </IconTile>
        )}
        <button
          aria-label={changeAriaLabel ?? changeLabel}
          className={cn(
            "absolute inset-0 grid cursor-pointer place-items-center bg-bg/75",
            radiusClass[radius],
            // Children mode can wrap a 44px tile: tighter padding/size so the label fits.
            children ? "px-[2px] text-[11px] leading-tight" : "px-2 text-[12px]",
            "text-center font-medium text-ink opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 motion-reduce:transition-none",
            focusRing,
          )}
          data-testid={LogoUploadTestId.Change}
          onClick={() => inputRef.current?.click()}
          type="button"
        >
          {changeLabel}
        </button>
        <input
          hidden
          accept={accept}
          data-testid={LogoUploadTestId.Input}
          onChange={handleChange}
          ref={inputRef}
          tabIndex={-1}
          type="file"
        />
        {children && canRemove && (
          <span className="absolute -top-[13px] -right-[13px] opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none">
            <Button
              aria-label={removeLabel}
              data-testid={LogoUploadTestId.Remove}
              icon="trash"
              intent="ghost"
              onClick={onRemove}
              size="sm"
            />
          </span>
        )}
      </span>
      {!children && canRemove && (
        <Button
          data-testid={LogoUploadTestId.Remove}
          icon="trash"
          intent="danger"
          onClick={onRemove}
          size="sm"
        >
          {removeLabel}
        </Button>
      )}
    </div>
  );
}
