import type { ReactNode } from "react";
import { Container, Stack, Typography } from "@zibby/design-system";
import { ProviderIcon } from "./ProviderIcon";

export interface LinkRowProps {
  providerId: string;
  /** Leading checkbox, when the row can be selected. */
  select?: ReactNode;
  /** Availability / state icon after the provider favicon. */
  status: ReactNode;
  /** The link itself; it takes the free width and truncates. */
  link: ReactNode;
  /** A short label right after the link (e.g. an error tag). */
  label?: ReactNode;
  /** Right part of line 1, before the destination and trailing controls (e.g. progress of size). */
  aside?: ReactNode;
  /** Where the file goes; omitted when it adds nothing (a link that follows its package). */
  destination?: string;
  destinationTestId?: string;
  /** Right end: meta and the row's controls. */
  trailing?: ReactNode;
  /** Optional second line (progress and info). */
  children?: ReactNode;
}

/**
 * The one row layout of the downloads page, shared by collected links and downloads. A lead
 * column `[select] [favicon] [status]` sits beside a content column whose line 1 is
 * `[link……] [label] [aside] [destination] [trailing]`; `children` are further lines under it,
 * aligned exactly with the link. A domain composite: slots only, no behaviour.
 */
export function LinkRow({
  providerId,
  select,
  status,
  link,
  label,
  aside,
  destination,
  destinationTestId,
  trailing,
  children,
}: LinkRowProps) {
  return (
    <Stack align="start" direction="row" gap="100">
      <Stack align="center" direction="row" gap="100" minHeight="26px" shrink={false}>
        {select}
        <ProviderIcon providerId={providerId} />
        {status}
      </Stack>
      <Container grow minW0>
        <Stack direction="col" gap="50">
          <Stack align="center" direction="row" gap="100" minHeight="26px">
            <Container grow minW0>
              {link}
            </Container>
            {label}
            {aside}
            {destination !== undefined ? (
              <Container minW0 maxWidth="16rem">
                <Typography
                  truncate
                  data-testid={destinationTestId}
                  size="sm"
                  title={destination}
                  type="note"
                  variant="tertiary"
                >
                  {destination}
                </Typography>
              </Container>
            ) : null}
            {trailing}
          </Stack>
          {children}
        </Stack>
      </Container>
    </Stack>
  );
}
