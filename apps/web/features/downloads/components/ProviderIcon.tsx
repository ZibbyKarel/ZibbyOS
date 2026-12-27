import { IconTile } from "@zibby/design-system";

export enum ProviderIconTestId {
  Root = "provider-icon",
}

/**
 * Providers whose favicon is bundled under `public/providers/<id>.png`. A provider not listed here
 * simply shows the neutral glyph, so a new provider works without an icon. Icons are static assets:
 * nothing is ever fetched from the provider's site at runtime.
 */
const BUNDLED = new Set(["webshare", "fastshare", "sdilej", "prehrajto", "hellspy"]);

export interface ProviderIconProps {
  providerId: string;
}

/**
 * The provider's small icon, decorative: the provider's name always stands next to it as text.
 * Composed from the DS `IconTile` (image with a glyph fallback), so no new DS primitive is needed.
 */
export function ProviderIcon({ providerId }: ProviderIconProps) {
  return (
    <span aria-hidden data-testid={ProviderIconTestId.Root}>
      <IconTile
        filled={false}
        glyph="link"
        size="xs"
        src={BUNDLED.has(providerId) ? `/providers/${providerId}.png` : undefined}
        tone="neutral"
      />
    </span>
  );
}
