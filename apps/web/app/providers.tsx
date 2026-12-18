"use client";

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, Suspense, useState } from "react";
import { useDesktopSwipeNavigation } from "../features/desktop/useDesktopSwipeNavigation";
import { useSystemConfigQuery } from "../features/system";
import { apiClient } from "../state/api";
import { AppearanceProvider } from "../state/appearance";
import { RunEventsProvider } from "../features/runs/runEvents";
import { InstanceAuthGate, relockOnInstanceTokenError } from "../features/instance-auth";
import { BootSplash } from "../components/layout/BootSplash/BootSplash";
import { BrandFavicon } from "../features/brand/BrandFavicon";
import { RouteProgress } from "../components/RouteProgress/RouteProgress";
import { Toaster } from "../components/Toaster/Toaster";
import {
  emitMutationError,
  isInlineErrorMutation,
  mutationRetry,
} from "../components/Toaster/toastBus";

/** `AppearanceProvider` fed the operator's density from the system config. Undefined
 *  until it loads, so `ThemeScript`'s cached value stays on screen meanwhile. */
function DensityAppearance({ children }: { children: ReactNode }) {
  const { data } = useSystemConfigQuery();
  return <AppearanceProvider density={data?.ui.density}>{children}</AppearanceProvider>;
}

export function Providers({ children }: { children: ReactNode }) {
  useDesktopSwipeNavigation();
  const [client] = useState(() => {
    const queryClient: QueryClient = new QueryClient({
      defaultOptions: {
        queries: { staleTime: 30_000, refetchOnWindowFocus: false },
      },
      // Always-answerable for writes: one wiring point surfaces every mutation error
      // (network / server / schema-drift — the cases ts-rest throws on) as a toast, so a
      // failed delete / create / toggle is never silent. The copy is localized in Toaster.
      // A mutation that renders its own inline error opts out with
      // `meta: { inlineError: true }` (no duplicate generic toast).
      // todo-39: an instance 401 anywhere re-checks the session, so the gate shows Unlock
      // instead of the app 401-ing silently (e.g. it loaded while the API was down).
      queryCache: new QueryCache({
        onError: (error, query) => relockOnInstanceTokenError(queryClient, error, query.queryKey),
      }),
      mutationCache: new MutationCache({
        onError: (error, variables, _context, mutation) => {
          relockOnInstanceTokenError(queryClient, error);
          if (isInlineErrorMutation(mutation)) return;
          // Retry only for a mutation that opts in with `meta: { retryable: true }`.
          emitMutationError(error, mutationRetry(error, variables, mutation));
        },
      }),
    });
    return queryClient;
  });
  return (
    <QueryClientProvider client={client}>
      <apiClient.ReactQueryProvider>
        {/* todo-39: an unpaired browser sees Unlock; nothing else (incl. /api/events) mounts. */}
        <InstanceAuthGate>
          <RunEventsProvider>
            {/* ZB-01/O-01/D-014: light is the default theme (was dark-only); a
              first-run browser with no stored choice and no matchMedia read
              falls back to light via `ThemeScript`'s `fallback` (root layout).
              ZB-11: `AppearanceProvider` owns the live `ThemeChoice` +
              reduced-motion state (`/system/settings/appearance` reads and
              writes both via `useAppearance()`) and wraps `DesignSystemProvider`
              itself so the resolved choice always drives the token swap. */}
            <DensityAppearance>
              <BootSplash>{children}</BootSplash>
              <BrandFavicon />
              <Toaster />
              <Suspense fallback={null}>
                <RouteProgress />
              </Suspense>
            </DensityAppearance>
          </RunEventsProvider>
        </InstanceAuthGate>
      </apiClient.ReactQueryProvider>
    </QueryClientProvider>
  );
}
