"use client";

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Button,
  Chip,
  Container,
  Panel,
  SegmentedControl,
  Stack,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import type { BrainGraphData, BrainNode } from "../brainModel";
import { layoutBrain } from "../brainLayout";
import { useAppearance } from "../../../state/appearance";
import {
  type BrainEngine,
  type EngineState,
  type HoverInfo,
  type LabelMode,
  MINIMAP,
  brainDegrees,
  createBrainEngine,
} from "./brainEngine";
import { SourceShape } from "./SourceShape";

export type { LabelMode } from "./brainEngine";

export enum BrainGraphTestId {
  Root = "brain-graph",
  Canvas = "brain-graph-canvas",
  ZoomIn = "brain-graph-zoom-in",
  ZoomOut = "brain-graph-zoom-out",
  Fit = "brain-graph-fit",
  Tooltip = "brain-graph-tooltip",
  Legend = "brain-graph-legend",
  Toolbar = "brain-graph-toolbar",
  Minimap = "brain-graph-minimap",
  MinimapCanvas = "brain-graph-minimap-canvas",
  MinimapToggle = "brain-graph-minimap-toggle",
  /** Visually hidden aria-live region: the note under the keyboard cursor. */
  Announce = "brain-graph-announce",
}

export interface BrainGraphProps {
  graph: BrainGraphData;
  /** CSS colour (a token reference) per source id. */
  sourceColor: (sourceId: string) => string;
  /** Display name per source id (tooltip + zone labels). */
  sourceName: (sourceId: string) => string;
  selectedId: string | null;
  /** Search hits: matching notes get a ring, the rest fade. null = no search. */
  matchIds: ReadonlySet<string> | null;
  onSelect: (id: string) => void;
  /** A click on empty canvas (not a node, not a drag) — drops the selection. */
  onDeselect?: () => void;
}

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";
const reducedMql = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(REDUCED_QUERY)
    : null;
const subscribeReduced = (onChange: () => void) => {
  const m = reducedMql();
  m?.addEventListener?.("change", onChange);
  return () => m?.removeEventListener?.("change", onChange);
};
/** The OS asks for reduced motion (live). Without `matchMedia` (server, jsdom) the graph is still. */
const useOsReducedMotion = () =>
  useSyncExternalStore(
    subscribeReduced,
    () => reducedMql()?.matches ?? true,
    () => true,
  );

/**
 * The brain canvas: the whole unified brain on one Canvas 2D, laid out in zones — the vault on the
 * left, the team KBs on the right, the Index and its "Most · <KB>" bridges in the middle — each
 * with a soft halo and a mono zone label. Leaf notes are small and unlabelled; maps of content
 * (the best-connected notes) are bigger and labelled. Rendering, camera, hit-testing and input
 * live in `createBrainEngine` outside React, so panning, hovering and animation frames cost no
 * React renders; this component only pushes props into the engine and owns the overlays (legend,
 * toolbar, minimap card, tooltip). Pan by dragging, zoom with the wheel or the toolbar, "Popisky"
 * picks the label density. Keyboard: the canvas is one tab stop — the arrow keys move a cursor to
 * the nearest note in that direction (announced through an aria-live region), Enter/Space selects
 * it, Escape deselects. The tree beside it stays the full keyboard twin.
 */
export const BrainGraph = memo(function BrainGraph({
  graph,
  sourceColor,
  sourceName,
  selectedId,
  matchIds,
  onSelect,
  onDeselect,
}: BrainGraphProps) {
  const t = useTranslations("knowledge.brain.graph");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<BrainEngine | null>(null);
  const [labels, setLabels] = useState<LabelMode>("auto");
  const [minimap, setMinimap] = useState(true);
  const [hover, setHover] = useState<HoverInfo | null>(null);
  const [announce, setAnnounce] = useState("");

  const { motion } = useAppearance();
  const osReduced = useOsReducedMotion();
  const still = motion === "reduced" || osReduced;
  const layout = useMemo(() => layoutBrain(graph), [graph]);
  const degrees = useMemo(() => brainDegrees(graph.edges), [graph.edges]);
  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);
  const color = useCallback(
    (n: BrainNode) => (n.hub ? "var(--color-ink)" : sourceColor(n.sourceId)),
    [sourceColor],
  );

  const notes = graph.nodes.filter((n) => !n.hub);
  const kbNames = [
    ...new Set(notes.filter((n) => n.sourceId !== "vault").map((n) => n.sourceId)),
  ].map((id) => sourceName(id).toUpperCase());
  const state: EngineState = {
    graph,
    layout,
    selectedId,
    matchIds,
    labels,
    still,
    color,
    zoneText: {
      vault: notes.some((n) => n.sourceId === "vault")
        ? `${t("zoneVault")} · ${sourceName("vault").toUpperCase()}`
        : null,
      kb: kbNames.length > 0 ? `${t("zoneKb")} · ${kbNames.join(" · ")}` : null,
      bridge: t("zoneBridge"),
    },
  };
  const stateRef = useRef(state);
  const cbRef = useRef({ onSelect, onDeselect });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const e = createBrainEngine(
      canvas,
      () => minimapRef.current,
      () => stateRef.current,
      {
        onSelect: (id) => cbRef.current.onSelect(id),
        onDeselect: () => cbRef.current.onDeselect?.(),
        onHover: setHover,
        onFocusNode: setAnnounce,
      },
    );
    engineRef.current = e;
    return () => {
      e.destroy();
      engineRef.current = null;
    };
  }, []);

  // Push the latest props into the engine; it reconciles and redraws without a React render.
  useEffect(() => {
    stateRef.current = state;
    cbRef.current = { onSelect, onDeselect };
    engineRef.current?.invalidate();
  });

  const tip = hover ? byId.get(hover.id) : undefined;

  return (
    <Container data-testid={BrainGraphTestId.Root} height="100%" position="relative" width="100%">
      <Container bottom="0" left="0" overflow="hidden" position="absolute" right="0" top="0">
        <canvas
          aria-label={t("label")}
          data-testid={BrainGraphTestId.Canvas}
          ref={canvasRef}
          role="application"
          tabIndex={0}
        />
      </Container>
      <Container
        aria-live="polite"
        data-testid={BrainGraphTestId.Announce}
        height="1px"
        overflow="hidden"
        position="absolute"
        width="1px"
      >
        {announce}
      </Container>

      {hover && tip && !tip.hub && (
        <Container
          data-testid={BrainGraphTestId.Tooltip}
          left={`${Math.min(hover.px + 14, hover.maxLeft)}px`}
          pointerEvents="none"
          position="absolute"
          top={`${hover.py + 14}px`}
          width="280px"
          zIndex={8}
        >
          <Panel elevated padding="150">
            <Stack gap="50">
              <Typography type="label" weight="semibold">
                {tip.label}
              </Typography>
              <Typography mono size="2xs" type="note" variant="tertiary">
                {sourceName(tip.sourceId)} · {tip.localId}
              </Typography>
              <Typography mono size="2xs" type="note" variant="secondary">
                {t("linksInOut", {
                  out: degrees.get(tip.id)?.out ?? 0,
                  in: degrees.get(tip.id)?.in ?? 0,
                })}
              </Typography>
              {tip.open && (
                <Chip dot tone="wait">
                  {t("openQuestion")}
                </Chip>
              )}
            </Stack>
          </Panel>
        </Container>
      )}

      <Container
        bottom="12px"
        data-testid={BrainGraphTestId.Legend}
        left="12px"
        position="absolute"
        zIndex={3}
      >
        <Panel padding="100">
          <Stack gap="50">
            <Stack align="center" direction="row" gap="75">
              <SourceShape color="var(--color-state-work)" shape="vault" />
              <Typography size="2xs" type="note" variant="secondary">
                {t("legendVault")}
              </Typography>
            </Stack>
            <Stack align="center" direction="row" gap="75">
              <SourceShape color="var(--color-state-done)" shape="kb" />
              <Typography size="2xs" type="note" variant="secondary">
                {t("legendKb")}
              </Typography>
            </Stack>
            <Stack align="center" direction="row" gap="75">
              <SourceShape color="var(--color-ink)" shape="hub" />
              <Typography size="2xs" type="note" variant="secondary">
                {t("legendHub")}
              </Typography>
            </Stack>
            <Stack align="center" direction="row" gap="75">
              <SourceShape color="var(--color-warn)" shape="ring" />
              <Typography size="2xs" type="note" variant="secondary">
                {t("legendOpen")}
              </Typography>
            </Stack>
            <Stack align="center" direction="row" gap="75">
              <SourceShape color="var(--color-ink-3)" shape="dashed" />
              <Typography size="2xs" type="note" variant="secondary">
                {t("legendUnsorted")}
              </Typography>
            </Stack>
            <Stack align="center" direction="row" gap="75">
              <SourceShape color="var(--color-ink-2)" shape="line" />
              <Typography size="2xs" type="note" variant="secondary">
                {t("legendLink")}
              </Typography>
            </Stack>
          </Stack>
        </Panel>
      </Container>

      <Container bottom="12px" position="absolute" right="12px" zIndex={3}>
        <Stack align="end" gap="100">
          {minimap && (
            <Container
              cursor="pointer"
              data-testid={BrainGraphTestId.Minimap}
              height={`${MINIMAP.h}px`}
              overflow="hidden"
              position="relative"
              width={`${MINIMAP.w}px`}
            >
              <canvas
                aria-label={t("minimap")}
                data-testid={BrainGraphTestId.MinimapCanvas}
                height={MINIMAP.h}
                onClick={(e) =>
                  engineRef.current?.minimapClick(e.nativeEvent.offsetX, e.nativeEvent.offsetY)
                }
                ref={minimapRef}
                role="img"
                width={MINIMAP.w}
              />
              <Container left="8px" pointerEvents="none" position="absolute" top="5px">
                <Typography mono size="2xs" type="note" variant="tertiary">
                  {t("minimap")}
                </Typography>
              </Container>
            </Container>
          )}
          <Container data-testid={BrainGraphTestId.Toolbar}>
            <Panel padding="50">
              <Stack align="center" direction="row" gap="50">
                <Button
                  aria-label={t("zoomIn")}
                  data-testid={BrainGraphTestId.ZoomIn}
                  icon="plus"
                  intent="ghost"
                  onClick={() => engineRef.current?.zoomBy(1.25)}
                  size="sm"
                />
                <Button
                  aria-label={t("zoomOut")}
                  data-testid={BrainGraphTestId.ZoomOut}
                  intent="ghost"
                  onClick={() => engineRef.current?.zoomBy(0.8)}
                  size="sm"
                >
                  −
                </Button>
                <Button
                  aria-label={t("fit")}
                  data-testid={BrainGraphTestId.Fit}
                  icon="expand"
                  intent="ghost"
                  onClick={() => engineRef.current?.fit()}
                  size="sm"
                />
                <Typography size="2xs" type="note" variant="tertiary">
                  {t("labels")}
                </Typography>
                <SegmentedControl
                  ariaLabel={t("labels")}
                  items={[
                    { value: "auto", label: t("labelsAuto") },
                    { value: "all", label: t("labelsAll") },
                    { value: "off", label: t("labelsOff") },
                  ]}
                  onChange={(v) => setLabels(v as LabelMode)}
                  size="sm"
                  value={labels}
                />
                <Button
                  aria-label={t("minimapToggle")}
                  aria-pressed={minimap}
                  data-testid={BrainGraphTestId.MinimapToggle}
                  icon="layout"
                  intent={minimap ? "secondary" : "ghost"}
                  onClick={() => setMinimap((v) => !v)}
                  size="sm"
                />
              </Stack>
            </Panel>
          </Container>
        </Stack>
      </Container>
    </Container>
  );
});
