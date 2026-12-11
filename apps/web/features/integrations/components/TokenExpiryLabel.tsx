import { useState } from "react";
import { useTranslations } from "next-intl";
import { Typography } from "@zibby/design-system";

export enum TokenExpiryLabelTestId {
  Root = "token-expiry-label",
}

export interface TokenExpiryLabelProps {
  /** `Integration.tokenExpiresAt`: ISO date, `null` = never expires, absent = unknown. */
  tokenExpiresAt: string | null | undefined;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** The label turns amber this close to expiry; rose once expired. */
const EXPIRY_AMBER_DAYS = 7;

/** Rose when expired, amber within 7 days of expiry; otherwise no state colour. */
export function tokenExpiryTone(tokenExpiresAt: string | null | undefined, now: number) {
  if (!tokenExpiresAt) return undefined;
  const msLeft = Date.parse(tokenExpiresAt) - now;
  if (msLeft <= 0) return "bad";
  return msLeft <= EXPIRY_AMBER_DAYS * DAY_MS ? "warn" : undefined;
}

/**
 * When the integration's access token expires — "No expiration date", or the date plus
 * "expires in N days" (partial days round up) / "token expired". Renders nothing while the
 * expiry is unknown (never tested, or the kind doesn't report it).
 */
export function TokenExpiryLabel({ tokenExpiresAt }: TokenExpiryLabelProps) {
  const t = useTranslations("integrations");
  // Lazy: Date.now() in render is lint-banned.
  const [now] = useState(() => Date.now());
  if (tokenExpiresAt === undefined) return null;
  const msLeft = tokenExpiresAt === null ? null : Date.parse(tokenExpiresAt) - now;
  return (
    <Typography
      mono
      truncate
      data-testid={TokenExpiryLabelTestId.Root}
      size="xs"
      tone={tokenExpiryTone(tokenExpiresAt, now)}
      type="note"
      variant="tertiary"
    >
      {msLeft === null || tokenExpiresAt === null
        ? t("tokenNoExpiry")
        : `${tokenExpiresAt.slice(0, 10)} · ${
            msLeft <= 0
              ? t("tokenExpired")
              : t("tokenExpiresIn", { days: Math.ceil(msLeft / DAY_MS) })
          }`}
    </Typography>
  );
}
