import { type AutonomyLevel, AutonomyLevelLabel } from "@zibby/design-system";
import { useTranslations } from "next-intl";

/** A gate tier (1 act silently, 2 act then report, 3 surface and wait), or a goal ceiling (`tier1`..`tier3`). */
export type TierLike = 1 | 2 | 3 | "tier1" | "tier2" | "tier3";

/**
 * UI naming only: the UI shows a tier as the autonomy level it behaves like. Gate semantics, stored
 * values and the API keep tiers. Tier 1 = Automat, Tier 2 = Poloautomat, Tier 3 = Ručně (the operator decides).
 */
export const tierLevel = (tier: TierLike): AutonomyLevel => {
  const n = typeof tier === "number" ? tier : Number(tier.slice(4));
  return n === 1 ? "auto" : n === 2 ? "semi" : "manual";
};

/** The tier's autonomy level name, in that level's colour. */
export function TierLevelLabel({ tier }: { tier: TierLike }) {
  const t = useTranslations("autonomyLevel");
  const level = tierLevel(tier);
  return <AutonomyLevelLabel level={level}>{t(level)}</AutonomyLevelLabel>;
}
