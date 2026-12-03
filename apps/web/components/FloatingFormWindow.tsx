"use client";

import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { AppFrameTestId, ChatDock } from "@zibby/design-system";
import { useIsPhone } from "../hooks/useIsPhone";

export interface FloatingFormWindowProps {
  title: ReactNode;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * A form in the same floating window as the new-note editor (DS `ChatDock` frame, no composer).
 * Portalled into the `AppFrame` dock slot so it sits bottom-right wherever the caller mounts it;
 * without a slot (tests, embedded pages) it renders in place.
 */
export function FloatingFormWindow({
  title,
  closeLabel,
  onClose,
  children,
}: FloatingFormWindowProps) {
  const phone = useIsPhone();
  const dock = (
    <ChatDock
      open
      closeLabel={closeLabel}
      compact={phone}
      headerStart={title}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      transcript={children}
    />
  );
  const slot = document.querySelector(`[data-testid="${AppFrameTestId.Dock}"]`);
  return slot ? createPortal(dock, slot) : dock;
}
