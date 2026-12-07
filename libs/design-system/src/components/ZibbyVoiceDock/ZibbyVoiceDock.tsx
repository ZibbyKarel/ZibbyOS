import type { ReactNode } from "react";
import { cn } from "../../utils/cn";
import { StatusDot } from "../StatusDot/StatusDot";

export enum ZibbyVoiceDockTestId {
  Root = "zibby-voice-dock-root",
  Status = "zibby-voice-dock-status",
  Transcript = "zibby-voice-dock-transcript",
  Interim = "zibby-voice-dock-interim",
  Wave = "zibby-voice-dock-wave",
  WaveBar = "zibby-voice-dock-wave-bar",
  Hints = "zibby-voice-dock-hints",
}

export interface ZibbyVoiceDockProps {
  /** State line ("Listening · English"). */
  status: ReactNode;
  /** Confirmed words heard so far (ink). The transcript is aria-live polite. */
  final?: string;
  /** The in-progress tail (muted). */
  interim?: string;
  /** Live mic level 0–1; drives the wave. */
  level?: number;
  /** Key hints under the wave ("release Space = send", "Esc cancel"). */
  hints?: ReactNode;
}

const BAR_PROFILE = [0.5, 0.8, 1, 0.7, 0.9, 0.6, 0.45] as const;

/**
 * The content of the overlay's voice dock (`.vd`, everything right of its 56 px orb): the sky
 * state line over the live transcript, and the mic-level wave over the key hints.
 */
export function ZibbyVoiceDock({ status, final, interim, level = 0, hints }: ZibbyVoiceDockProps) {
  const lvl = Math.max(0, Math.min(1, level));
  return (
    <div
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3.5 font-sans"
      data-testid={ZibbyVoiceDockTestId.Root}
    >
      <div className="min-w-0">
        <div
          className="mb-1 flex items-center gap-2 text-[12px] text-state-think"
          data-testid={ZibbyVoiceDockTestId.Status}
        >
          {/* Live (mock `.d live`); per the DS living rules a `thinking` dot stays matte. */}
          <StatusDot pulse size="75" tone="thinking" />
          {status}
        </div>
        <div
          aria-live="polite"
          className="text-[20px] leading-[1.35] tracking-[-0.015em] text-ink"
          data-testid={ZibbyVoiceDockTestId.Transcript}
        >
          {final}
          {final && interim ? " " : null}
          {interim ? (
            <span className="text-ink-3" data-testid={ZibbyVoiceDockTestId.Interim}>
              {interim}
            </span>
          ) : null}
        </div>
      </div>
      <div
        className="flex flex-col items-end gap-2 text-[11.5px] text-ink-3"
        data-testid={ZibbyVoiceDockTestId.Hints}
      >
        <span
          aria-hidden="true"
          className="inline-flex h-7 items-center gap-[3px]"
          data-testid={ZibbyVoiceDockTestId.Wave}
        >
          {BAR_PROFILE.map((p, i) => (
            <i
              className={cn(
                "block h-6 w-[3px] origin-center rounded-sm bg-state-think",
                "transition-transform duration-75 motion-reduce:transition-none",
              )}
              data-testid={ZibbyVoiceDockTestId.WaveBar}
              key={i}
              style={{ transform: `scaleY(${Number(Math.max(0.2, lvl * p).toFixed(3))})` }}
            />
          ))}
        </span>
        {hints}
      </div>
    </div>
  );
}
