import type { ReactNode, Ref } from "react";
import { focusRing } from "../../utils/focus";
import { Icon } from "../Icon/Icon";

export enum ZibbyContextChipTestId {
  Root = "zibby-context-chip-root",
  Label = "zibby-context-chip-label",
  Text = "zibby-context-chip-text",
  Close = "zibby-context-chip-close",
}

export interface ZibbyContextChipProps {
  /** Quiet lead word, e.g. "About" / "Target". */
  label: string;
  /** The context itself. */
  children: ReactNode;
  /** Accessible name of the remove button. */
  closeLabel: string;
  onClose: () => void;
  "data-testid"?: string;
  ref?: Ref<HTMLSpanElement>;
}

/** Quiet context chip above the composer input (`.ctx`): 24 px, panel-2, label + text + remove. */
export function ZibbyContextChip({
  label,
  children,
  closeLabel,
  onClose,
  "data-testid": testId = ZibbyContextChipTestId.Root,
  ref,
}: ZibbyContextChipProps) {
  return (
    <span
      className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-[7px] border border-line bg-panel-2 pr-1 pl-2 text-[12px] text-ink-2"
      data-testid={testId}
      ref={ref}
    >
      <b className="font-medium text-ink-3" data-testid={ZibbyContextChipTestId.Label}>
        {label}
      </b>
      <span className="max-w-[380px] truncate" data-testid={ZibbyContextChipTestId.Text}>
        {children}
      </span>
      <button
        aria-label={closeLabel}
        className={`grid h-[18px] w-[18px] cursor-pointer place-items-center rounded-[5px] border-none bg-transparent p-0 text-ink-3 hover:bg-raised hover:text-ink ${focusRing}`}
        data-testid={ZibbyContextChipTestId.Close}
        onClick={onClose}
        type="button"
      >
        <Icon name="x" size="xs" />
      </button>
    </span>
  );
}
