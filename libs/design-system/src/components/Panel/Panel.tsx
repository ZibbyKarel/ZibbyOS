import type { HTMLAttributes, ReactNode, Ref } from "react";
import { Container } from "../Container/Container";
import { Card, type CardProps } from "../Card/Card";
import type { Padding } from "../../tokens";
import { cn } from "../../utils/cn";

export enum PanelTestId {
  Root = "panel-root",
  Header = "panel-header",
  Body = "panel-body",
}

export interface PanelProps extends Omit<HTMLAttributes<HTMLDivElement>, "className"> {
  /** Left-aligned header content (icon + label). Omit for a header-less frame. */
  header?: ReactNode;
  /** Right-aligned header content (meta, status, actions). */
  headerEnd?: ReactNode;
  /** Draw the rule under the header (default). `false` = a quiet header: no rule, tighter, muted `headerEnd`. */
  headerRule?: boolean;
  /** Body padding token; omit to let the body content own its spacing. */
  padding?: Padding;
  /** Elevated panel: one step above surface, with the elevation shadow. */
  elevated?: boolean;
  /** Surface step — lets a panel nested inside another panel sit one shade darker
   *  (e.g. a row on its section's own panel). Defaults to `Card`'s own default
   *  ("surface") when omitted. */
  background?: CardProps["background"];
  /** Corner radius — defaults to `Card`'s own default ("lg") when omitted. */
  radius?: CardProps["radius"];
  /** Forces a solid `--ink` border — see {@link CardProps.borderTone}. */
  borderTone?: CardProps["borderTone"];
  ref?: Ref<HTMLDivElement>;
}

/**
 * The single titled surface (design `ZtPanel`): a clipped, matte {@link Card}. State
 * never tints the panel itself — put a `StatePill`/`StatusDot` in the header or an
 * `Alert` banner in the body.
 */
export function Panel({
  header,
  headerEnd,
  headerRule = true,
  padding,
  elevated = false,
  background,
  radius,
  borderTone,
  children,
  ref,
  ...rest
}: PanelProps) {
  return (
    <Card
      clip
      background={background}
      borderTone={borderTone}
      data-testid={PanelTestId.Root}
      elevated={elevated}
      radius={radius}
      ref={ref}
      {...rest}
    >
      {(header || headerEnd) && (
        <div
          className={cn(
            "flex items-center gap-2 px-4 font-sans text-widget-t2 text-ink",
            headerRule ? "border-b border-line py-2.5" : "pt-3.5",
          )}
          data-testid={PanelTestId.Header}
        >
          {header}
          {headerEnd && (
            <span className={cn("ml-auto", !headerRule && "text-meta text-ink-3")}>
              {headerEnd}
            </span>
          )}
        </div>
      )}
      {padding !== undefined ? (
        <Container data-testid={PanelTestId.Body} padding={padding}>
          {children}
        </Container>
      ) : (
        <div data-testid={PanelTestId.Body}>{children}</div>
      )}
    </Card>
  );
}
