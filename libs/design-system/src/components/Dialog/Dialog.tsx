"use client";
import type { ReactNode } from "react";
import { useEffect, useId, useRef } from "react";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import { useOverlayStack } from "../../hooks/useOverlayStack";
import { Row } from "../Stack/Stack";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export type DialogWidth = "sm" | "md" | "lg" | "xl" | "2xl" | "full";

export enum DialogTestId {
  Overlay = "dialog-overlay",
  Root = "dialog-root",
  Header = "dialog-header",
  Title = "dialog-title",
  Description = "dialog-description",
  CloseButton = "dialog-close-button",
  Body = "dialog-body",
  Footer = "dialog-footer",
  HeaderActions = "dialog-header-actions",
}

const dialogWidthPx: Record<DialogWidth, string> = {
  sm: "360px",
  md: "460px",
  lg: "600px",
  xl: "800px",
  "2xl": "1000px",
  // Near-viewport canvas modal (e.g. the workflow node-graph editor). Capped by
  // the shared `maxWidth: calc(100vw - 32px)` so it never overflows the screen.
  full: "1320px",
};

/**
 * `full` also takes a definite height so a flex-`1` body can host a scrollable
 * canvas; every other width hugs its content (height left unset).
 */
const dialogHeight: Partial<Record<DialogWidth, string>> = {
  full: "min(860px, calc(100vh - 80px))",
};

export interface DialogProps {
  open: boolean;
  onClose?: () => void;
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Extra controls in the header, just before the close button (e.g. a help `Tooltip`). */
  headerActions?: ReactNode;
  width?: DialogWidth;
  /**
   * Expand to fill the viewport (minus the standard margins), overriding `width`.
   * For canvas-style dialogs that benefit from maximum working area.
   */
  fullscreen?: boolean;
  /** Accessible name override (use when `title` is non-string content). */
  ariaLabel?: string;
  /** Accessible label for the header close button. */
  closeLabel?: string;
  children?: ReactNode;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  actions,
  headerActions,
  width = "md",
  fullscreen = false,
  ariaLabel,
  closeLabel = "Close dialog",
  children,
}: DialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const { isTopmost } = useOverlayStack(open);

  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (!isTopmost()) return;
      if (e.key === "Escape") {
        onClose?.();
        return;
      }
      if (e.key !== "Tab") return;
      const container = dialogRef.current;
      if (!container) return;
      const focusable = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      const first = focusable.at(0);
      const last = focusable.at(-1);
      if (!first || !last) {
        e.preventDefault();
        container.focus();
        return;
      }
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || active === container) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open, onClose, isTopmost]);

  useEffect(() => {
    if (open) {
      const prev = document.activeElement as HTMLElement | null;
      dialogRef.current?.focus();
      return () => {
        // The opener may have unmounted while the dialog was up.
        if (prev?.isConnected) prev.focus();
      };
    }
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-overlay)]"
      data-testid={DialogTestId.Overlay}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
      role="presentation"
    >
      <div
        aria-modal
        aria-describedby={description ? descriptionId : undefined}
        aria-label={ariaLabel}
        aria-labelledby={title && !ariaLabel ? titleId : undefined}
        className={cn(
          "relative flex max-h-[calc(100vh-64px)] flex-col bg-sheet border border-line-2 rounded-lg shadow-[var(--shadow-pop)] animate-scale-in motion-reduce:animate-none",
          focusRing,
        )}
        data-testid={DialogTestId.Root}
        ref={dialogRef}
        role="dialog"
        style={{
          width: fullscreen ? "calc(100vw - 32px)" : dialogWidthPx[width],
          maxWidth: "calc(100vw - 32px)",
          height: fullscreen ? "calc(100vh - 64px)" : dialogHeight[width],
        }}
        tabIndex={-1}
      >
        {title && (
          <DialogHeader
            closeLabel={closeLabel}
            description={description}
            descriptionId={descriptionId}
            headerActions={headerActions}
            onClose={onClose}
            title={title}
            titleId={titleId}
          />
        )}
        {children && <DialogBody>{children}</DialogBody>}
        {actions && <DialogFooter>{actions}</DialogFooter>}
      </div>
    </div>
  );
}

function DialogHeader({
  title,
  titleId,
  description,
  descriptionId,
  onClose,
  headerActions,
  closeLabel = "Close dialog",
}: {
  title: ReactNode;
  titleId: string;
  description?: ReactNode;
  descriptionId: string;
  onClose?: () => void;
  headerActions?: ReactNode;
  closeLabel?: string;
}) {
  return (
    <div
      className="px-5 pt-4 pb-[14px] border-b border-line shrink-0"
      data-testid={DialogTestId.Header}
    >
      <Row gap="150" justify="between">
        <div
          className="min-w-0 flex-1 wrap-anywhere font-sans font-semibold text-[15px] leading-5 text-ink"
          data-testid={DialogTestId.Title}
          id={titleId}
        >
          {title}
        </div>
        <Row align="center" gap="100" shrink={false}>
          {headerActions && <div data-testid={DialogTestId.HeaderActions}>{headerActions}</div>}
          {onClose && (
            <button
              aria-label={closeLabel}
              className={cn(
                "bg-transparent border-none cursor-pointer text-ink-3 p-0.5 leading-none text-base rounded-sm hover:text-ink",
                focusRing,
              )}
              data-testid={DialogTestId.CloseButton}
              onClick={onClose}
            >
              ✕
            </button>
          )}
        </Row>
      </Row>
      {description && (
        <p
          className="mt-1.5 text-[12.5px] text-ink-2 leading-relaxed"
          data-testid={DialogTestId.Description}
          id={descriptionId}
        >
          {description}
        </p>
      )}
    </div>
  );
}

export function DialogBody({ children }: { children: ReactNode }) {
  return (
    <div className="px-5 py-4 overflow-y-auto flex-1" data-testid={DialogTestId.Body}>
      {children}
    </div>
  );
}

function DialogFooter({ children }: { children: ReactNode }) {
  return (
    <div className="px-5 pt-3 pb-4 border-t border-line shrink-0" data-testid={DialogTestId.Footer}>
      <Row gap="100" justify="end">
        {children}
      </Row>
    </div>
  );
}
