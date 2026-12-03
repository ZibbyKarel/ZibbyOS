"use client";
import { useRouter } from "next/navigation";
import { Container, Icon, Pressable, Typography } from "@zibby/design-system";
import { useWdT } from "./useWdT";
import { type GroupBox, flowPath, leftPort, rightPort } from "./canvasLayout";
import { phaseName } from "./PhaseCard";

export enum ExpandedGroupTestId {
  Root = "workflow-group",
  Collapse = "workflow-group-collapse",
  Open = "workflow-group-open",
}

export interface ExpandedGroupProps {
  group: GroupBox;
  /** Child workflow display name. */
  workflowName?: string;
  onCollapse: (key: string) => void;
}

/**
 * A child workflow expanded in place: a bordered box (drawn behind the cards) that names the
 * parent phase it belongs to, with a collapse control and a link to the child's own detail page.
 * The child phase cards and the connectors between them are drawn on top by the canvas.
 */
export function ExpandedGroup({ group, workflowName, onCollapse }: ExpandedGroupProps) {
  const t = useWdT("workflowDetail.canvas");
  const router = useRouter();
  const { rect, items } = group;
  const name = workflowName ?? group.workflow;
  return (
    <>
      <Container
        data-nopan=""
        data-testid={`${ExpandedGroupTestId.Root}-${group.key}`}
        left={`${rect.x}px`}
        position="absolute"
        style={{
          width: rect.w,
          height: rect.h,
          zIndex: 2,
          border: "1.5px dashed var(--color-border-strong)",
          borderRadius: 16,
          background: "color-mix(in srgb, var(--color-ink) 3%, transparent)",
        }}
        top={`${rect.y}px`}
      >
        <Container
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            height: 36,
            padding: "0 10px 0 14px",
          }}
        >
          <Icon name="flow" size="xs" tone="dim" />
          <Container grow minW0>
            <Typography truncate size="xs" type="note" weight="semibold">
              {`${phaseName(group.title)} · ↳ ${name}`}
            </Typography>
          </Container>
          <Pressable
            aria-label={t("groupOpenAria", { workflow: name })}
            data-testid={ExpandedGroupTestId.Open}
            onClick={(e) => {
              e.stopPropagation();
              router.push(`/work/workflows/${encodeURIComponent(group.workflow)}`);
            }}
            title={t("groupOpen")}
          >
            <Icon name="external" size="xs" tone="dim" />
          </Pressable>
          <Pressable
            aria-label={t("groupCollapseAria", { phase: phaseName(group.title) })}
            data-testid={ExpandedGroupTestId.Collapse}
            onClick={(e) => {
              e.stopPropagation();
              onCollapse(group.key);
            }}
            title={t("groupCollapse")}
          >
            <Icon name="collapse" size="xs" tone="dim" />
          </Pressable>
        </Container>
      </Container>
      <svg
        aria-hidden="true"
        height="1"
        // eslint-disable-next-line react/forbid-dom-props
        style={{ position: "absolute", left: 0, top: 0, overflow: "visible", zIndex: 2 }}
        width="1"
      >
        {items.slice(1).map((it, i) => (
          <path
            d={flowPath(rightPort(items[i]!.rect), leftPort(it.rect))}
            fill="none"
            key={it.key}
            stroke="var(--color-ink-3)"
            strokeWidth={1.5}
          />
        ))}
      </svg>
    </>
  );
}
