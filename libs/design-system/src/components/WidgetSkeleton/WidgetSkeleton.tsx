import type { CSSProperties, ReactNode } from "react";
import { cn } from "../../utils/cn";

export enum WidgetSkeletonTestId {
  Root = "widget-skeleton-root",
  Block = "widget-skeleton-block",
}

/** Body silhouette of a board widget while it loads (Bridge widgets design `skel(kind)`). */
export type WidgetSkeletonKind =
  | "hero"
  | "num"
  | "rail"
  | "axis"
  | "tiles"
  | "lines"
  | "chips"
  | "cards"
  | "meters"
  | "tree"
  | "paper";

export interface WidgetSkeletonProps {
  kind: WidgetSkeletonKind;
  /** Accessible name of the busy region. */
  label?: string;
}

/** One shimmer block. ponytail: `animate-pulse` stands in for the design's 1.4s gradient shimmer (no keyframes token yet). */
function B({ w, h, r = 6 }: { w: number | string; h: number; r?: number }) {
  return (
    <i
      aria-hidden="true"
      className="block flex-none animate-pulse bg-ink/[0.07] motion-reduce:animate-none"
      data-testid={WidgetSkeletonTestId.Block}
      style={{ width: w, height: h, borderRadius: r }}
    />
  );
}

const Row = ({ children, gap = 10 }: { children: ReactNode; gap?: number }) => (
  <div className="flex items-center" style={{ gap }}>
    {children}
  </div>
);

const Col = ({
  children,
  gap = 6,
  style,
}: {
  children: ReactNode;
  gap?: number;
  style?: CSSProperties;
}) => (
  <div className="flex min-w-0 flex-col" style={{ gap, ...style }}>
    {children}
  </div>
);

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const CHIP_WIDTHS = [140, 170, 120, 150];
const TREE = [0, 1, 1, 0, 1, 0];

function shapes(kind: WidgetSkeletonKind): ReactNode {
  switch (kind) {
    case "hero":
      return (
        <>
          <B h={11} w="30%" />
          <B h={30} w="62%" />
          <B h={12} w="94%" />
          <B h={12} w="88%" />
          <B h={12} w="54%" />
        </>
      );
    case "num":
      return (
        <Row gap={18}>
          {range(4).map((i) => (
            <Col gap={8} key={i} style={{ flex: 1 }}>
              <B h={36} w="70%" />
              <B h={10} w="90%" />
              <B h={18} w="100%" />
            </Col>
          ))}
        </Row>
      );
    case "rail":
      return (
        <>
          <B h={72} r={9} w="100%" />
          <B h={72} r={9} w="100%" />
          <B h={10} w="40%" />
          <B h={60} r={9} w="100%" />
          <B h={10} w="70%" />
        </>
      );
    case "axis":
      return (
        <>
          <B h={34} w="100%" />
          {range(4).map((i) => (
            <Row key={i}>
              <B h={14} r={4} w={14} />
              <B h={11} w="55%" />
              <span className="flex-1" />
              <B h={11} w={70} />
            </Row>
          ))}
        </>
      );
    case "tiles":
      return (
        <div className="grid gap-[8px] [grid-template-columns:repeat(auto-fill,minmax(110px,1fr))]">
          {range(6).map((i) => (
            <B h={70} key={i} r={10} w="100%" />
          ))}
        </div>
      );
    case "lines":
      return range(5).map((i) => (
        <Row key={i}>
          <B h={22} w={22} />
          <Col style={{ flex: 1 }}>
            <B h={9} w="40%" />
            <B h={11} w="85%" />
          </Col>
        </Row>
      ));
    case "chips":
      return (
        <div className="flex flex-wrap gap-[10px]">
          {CHIP_WIDTHS.map((w) => (
            <B h={44} key={w} r={99} w={w} />
          ))}
        </div>
      );
    case "cards":
      return (
        <>
          <B h={150} r={11} w="100%" />
          <B h={10} w="80%" />
        </>
      );
    case "meters":
      return range(4).map((i) => (
        <Col gap={7} key={i}>
          <B h={10} w="50%" />
          <B h={6} r={9} w="100%" />
        </Col>
      ));
    case "tree":
      return TREE.map((d, i) => (
        <Row key={i}>
          <span className="flex-none" style={{ width: d * 22 }} />
          <B h={13} r={3} w={13} />
          <B h={11} w={d ? "50%" : "35%"} />
        </Row>
      ));
    case "paper":
      return range(4).map((i) => (
        <Row key={i}>
          <B h={16} r={4} w={16} />
          <B h={11} w="65%" />
        </Row>
      ));
  }
}

/** Loading placeholder shaped like the widget's real body (`kind`) — `role="status"`, `aria-busy`. */
export function WidgetSkeleton({ kind, label }: WidgetSkeletonProps) {
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className={cn("flex flex-col gap-[10px] px-[12px] py-[6px]")}
      data-kind={kind}
      data-testid={WidgetSkeletonTestId.Root}
      role="status"
    >
      {shapes(kind)}
    </div>
  );
}
