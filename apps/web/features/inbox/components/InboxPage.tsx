"use client";

import type { InboxItemsResponse, InboxSourceError } from "@zibby/contracts";
import { Button, Container, EmptyState, Stack, WidgetSkeleton } from "@zibby/design-system";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { QueryError } from "../../../components/LoadError/QueryError";
import { InboxBanners } from "./InboxBanners";
import { InboxFilterBar } from "./InboxFilterBar";
import { InboxHeader, type InboxView } from "./InboxHeader";

export enum InboxPageTestId {
  NoIntegrations = "inbox-no-integrations",
}

export interface InboxPageProps {
  view: InboxView;
  /** Items response — feeds the `Sync` button and the "no integrations" gate. */
  items: InboxItemsResponse | undefined;
  /** The query whose result the page body renders; it alone decides loading / error. */
  status: { isPending: boolean; isError: boolean; refetch: () => unknown };
  /** Per-integration failures from every response the page used (non-blocking). */
  errors: InboxSourceError[];
  children: ReactNode;
}

/** Grey row-shaped skeleton (`role=status`) — the Inbox loading state, inside the area that loads. */
export function InboxLoading() {
  const t = useTranslations("common");
  return <WidgetSkeleton kind="lines" label={t("loading")} />;
}

/**
 * The frame every Inbox list page shares: header (title + sync), the filter bar, the
 * per-integration banners and the body. Loading and whole-request error replace only the
 * body, so the header and the filter never move; "no integrations" replaces everything below
 * the header.
 */
export function InboxPage({ view, items, status, errors, children }: InboxPageProps) {
  const t = useTranslations("inboxPage");
  const router = useRouter();
  const noIntegrations = !status.isPending && !status.isError && items?.syncProjectIds.length === 0;

  return (
    <Container padding={["300", "350"]}>
      <Stack gap="250">
        <InboxHeader
          syncProjectIds={items?.syncProjectIds}
          syncedAt={items?.syncedAt}
          view={view}
        />
        {noIntegrations ? (
          <EmptyState
            action={
              <Button onClick={() => router.push("/projects" as Route)} size="sm">
                {t("noIntegrations.action")}
              </Button>
            }
            body={t("noIntegrations.body")}
            data-testid={InboxPageTestId.NoIntegrations}
            title={t("noIntegrations.title")}
          />
        ) : (
          <>
            <InboxFilterBar />
            <InboxBanners errors={errors} />
            {status.isPending ? (
              <InboxLoading />
            ) : status.isError ? (
              <QueryError onRetry={() => void status.refetch()} />
            ) : (
              children
            )}
          </>
        )}
      </Stack>
    </Container>
  );
}
