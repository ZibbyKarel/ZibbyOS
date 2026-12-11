"use client";

import { type Agent, type AgentThinking } from "@zibby/contracts";
import { Tag, type TagProps } from "@zibby/design-system";
import { useTranslations } from "next-intl";

/**
 * Generic runtime badges — the model and thinking-level tags shared by agents and
 * workflow phases (both carry the same `model`/`thinking` runtime knobs). Domain-neutral
 * and feature-neutral: they live here, not inside either feature, so agents don't have to
 * reach into the workflows canvas for them.
 */

/** Per-run model badge (opus / sonnet / haiku …); an OpenAI model reads `openai · <id>` in its own tone. */
export function ModelBadge({
  model,
  provider,
  label,
}: {
  model: string;
  provider?: "openai";
  /** Replaces the text (e.g. "Sonnet" or an exact engine model). */
  label?: string;
}) {
  const t = useTranslations("phase");
  return (
    <Tag title={t("modelTitle")}>{label ?? (provider ? `${provider} · ${model}` : model)}</Tag>
  );
}

const thinkingTone = (level: AgentThinking = "low"): TagProps["tone"] =>
  ({
    high: "ok" as TagProps["tone"],
    medium: "warn" as TagProps["tone"],
    low: "neutral" as TagProps["tone"],
  })[level];

/** Thinking-level badge (high / medium / low). Tolerates an absent level (→ low). */
export function ThinkBadge({ level }: { level: Agent["thinking"] }) {
  const t = useTranslations("phase");
  return (
    <Tag title={t("thinkTitle")} tone={thinkingTone(level)}>
      ◇ {level}
    </Tag>
  );
}
