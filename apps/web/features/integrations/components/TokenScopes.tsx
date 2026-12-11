import { useTranslations } from "next-intl";
import { Stack, Tag, Typography } from "@zibby/design-system";

export enum TokenScopesTestId {
  Root = "token-scopes",
}

export interface TokenScopesProps {
  /** `Integration.tokenScopes`: scope names from the last connection test; absent = unknown. */
  scopes: string[] | undefined;
}

/** "Permissions" line under the expiry label; renders nothing while the scopes are unknown. */
export function TokenScopes({ scopes }: TokenScopesProps) {
  const t = useTranslations("integrations");
  if (scopes === undefined) return null;
  return (
    <Stack data-testid={TokenScopesTestId.Root} gap="50">
      <Typography size="xs" type="note" variant="tertiary">
        {t("tokenScopesLabel")}
      </Typography>
      {scopes.length === 0 ? (
        <Typography size="xs" type="note" variant="tertiary">
          {t("tokenScopesNone")}
        </Typography>
      ) : (
        <Stack wrap direction="row" gap="50">
          {scopes.map((s) => (
            <Tag mono key={s}>
              {s}
            </Tag>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
