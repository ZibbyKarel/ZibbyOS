"use client";

import { type ReactNode, Suspense, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  APP_FRAME_MAIN_CONTENT_ID,
  AppFrame,
  AppHeader,
  BrandMark,
  type BrandMarkState,
  Button,
  Container,
  MobileMenu,
  MobileToolbar,
  SectionTrack,
  Stack,
  SubNav,
} from "@zibby/design-system";
import { CatalogProvider } from "../../../state/store";
import { NewTaskProvider } from "../../../features/tasks";
import { NoteDock } from "../../../features/knowledge/components/NoteDock";
import { OpenNoteDockProvider } from "../../../features/knowledge/noteDockContext";
import { ChatProvider, useChat } from "../../../features/chat";
import { ZibbyHost, ZibbyLiveProvider } from "../../../features/zibby";
import { CommandPaletteHost, useCommandPaletteHotkey } from "../../../features/command-palette";
import { ApprovalSheet } from "../../../features/approvals/components/ApprovalSheet";
import { useApprovalSheetParam } from "../../../features/approvals/useApprovalSheetParam";
import { counterSuffix } from "../../../features/inbox/inbox";
import { useInboxCounts } from "../../../features/inbox/useInboxCounts";
import { useApprovalsQuery } from "../../../features/approvals/queries";
import { useRunsQuery } from "../../../features/runs/queries";
import { ApiDownNotice } from "../../../features/runs";
import { useIsPhone } from "../../../hooks/useIsPhone";
import { useIsEmbedded } from "../../../hooks/useIsEmbedded";
import { NotificationBell } from "../../../features/notifications";
import { MachineNameDialog } from "../../../features/machine";
import { DesktopUpdateHost } from "../../../features/desktop-update/DesktopUpdateHost";
import { RecipesStatusChip } from "../../../features/system/components/RecipesStatusChip";
import { RecipesSyncButton } from "../../../features/system/components/RecipesSyncButton";
import { MachineSwitcher, useIsRemoteMode } from "../../../features/remote";
import {
  ApprovalNotifier,
  ZibbyModeChange,
  ZibbyModeControl,
  useAutonomyQuery,
} from "../../../features/autonomy";
import {
  PinPageDialog,
  SubnavPinButton,
  type SubnavPinEntityKind,
  pinHrefFor,
  usePagePins,
} from "../../../features/pins";
import { SettingsCrumbBar } from "../../../features/settings/components/SettingsCrumbBar";
import { PageActionsSlotProvider } from "../PageActions";
import { PageBreadcrumbSlotProvider } from "../PageBreadcrumb";
import { NewMenu, PreferencesMenu } from "./HeaderControls";
import { NavLink } from "./NavLink";
import { type HeaderCollapseLevel, useHeaderCollapse } from "./useHeaderCollapse";
import { useSectionHotkeys } from "./useSectionHotkeys";
import { SECTIONS, type SectionId, type SubTabConfig, sectionForPath } from "../../../state/config";

export enum AppShellTestId {
  PinToggle = "app-shell-pin-toggle",
  PageActions = "app-shell-page-actions",
  Embedded = "app-shell-embedded",
}

/** `/<kind>/<id>` (and its sub-tabs) — a company/project/team detail
 *  page, never its `/new` creation screen (spec step 5). */
function matchEntityDetail(
  pathname: string,
): { kind: SubnavPinEntityKind; id: string; href: string } | null {
  const match = /^\/(companies|projects|teams)\/([^/]+)/.exec(pathname);
  if (!match) return null;
  const [, kind, id] = match as unknown as [string, SubnavPinEntityKind, string];
  if (!id || id === "new") return null;
  return { kind, id, href: `/${kind}/${id}` };
}

/** The header's sections, in display order (Settings lives in the preferences menu only). */
const NAV_SECTIONS = SECTIONS.filter((section) => section.id !== "system");
const NAV_HREFS = NAV_SECTIONS.map((section) => section.href);

/**
 * The section nav (`AppHeader`'s `nav` slot) — a `SectionTrack` of links. Each section's `href`
 * is today's closest existing route (`SECTIONS`, ZB-01); the dashboard carries an amber dot while
 * something waits for the operator.
 */
function SectionNav({
  active,
  attention,
  iconOnlyInactive,
}: {
  active: SectionId;
  attention: boolean;
  /** Narrow header: only the active section keeps its label. */
  iconOnlyInactive: boolean;
}) {
  const t = useTranslations("nav");
  const tShell = useTranslations("shell");
  return (
    <SectionTrack
      ariaLabel={tShell("sectionsAria")}
      items={NAV_SECTIONS.map((section, index) => ({
        href: section.href,
        label: t(section.id),
        icon: section.glyph,
        active: section.id === active,
        attention: attention && section.id === "dashboard",
        iconOnly: iconOnlyInactive && section.id !== active,
        shortcut: index < 9 ? `⌥ ${index + 1}` : undefined,
      }))}
      linkComponent={NavLink}
    />
  );
}

/** The sub-nav tab owning `pathname`: the longest `matchPrefix ?? href` it equals
 *  or prefixes (so a detail page like `/projects/x` keeps `/projects`
 *  active). Returns the tab and the prefix that matched. */
function activeSubNavTab<T extends { href: string; matchPrefix?: string }>(
  tabs: readonly T[],
  pathname: string,
): { tab: T; prefix: string } | null {
  let best: { tab: T; prefix: string } | null = null;
  for (const tab of tabs) {
    const prefix = tab.matchPrefix ?? tab.href;
    if (
      (pathname === prefix || pathname.startsWith(`${prefix}/`)) &&
      prefix.length > (best?.prefix.length ?? -1)
    ) {
      best = { tab, prefix };
    }
  }
  return best;
}

function activeSubNavHref(
  tabs: readonly { href: string; matchPrefix?: string }[],
  pathname: string,
): string | null {
  return activeSubNavTab(tabs, pathname)?.tab.href ?? null;
}

/** Sub-nav page-pin toggle — pins unpinned pages via `PinPageDialog`
 *  (`onPinRequested`), unpins immediately. */
function PagePinToggle({
  currentHref,
  onPinRequested,
}: {
  currentHref: string;
  onPinRequested: () => void;
}) {
  const t = useTranslations("shell");
  const { isPagePinned, unpinPage } = usePagePins();
  const pinned = isPagePinned(currentHref);
  return (
    <Button
      aria-label={t(pinned ? "pageUnpinAria" : "pagePinAria")}
      aria-pressed={pinned}
      data-testid={AppShellTestId.PinToggle}
      icon="pin"
      intent={pinned ? "secondary" : "ghost"}
      onClick={() => (pinned ? unpinPage(currentHref) : onPinRequested())}
      size="sm"
    />
  );
}

/** Page-pin control: a company/project/team detail page (never /new) gets the
 *  entity "+ PIN"/"PINNED" toggle (spec step 5), every other page the page toggle. */
function PinControl({
  pathname,
  currentHref,
  onPinRequested,
}: {
  pathname: string;
  currentHref: string;
  onPinRequested: () => void;
}) {
  // The Bridge (`/dashboard`, the "Můstek" tab) is not pinnable.
  if (pathname === "/dashboard") return null;
  const entity = matchEntityDetail(pathname);
  return entity ? (
    <SubnavPinButton href={entity.href} id={entity.id} key={entity.href} kind={entity.kind} />
  ) : (
    <PagePinToggle currentHref={currentHref} onPinRequested={onPinRequested} />
  );
}

function SectionSubNav({
  active,
  trail,
  pageActions,
  currentHref,
  onPinRequested,
}: {
  active: SectionId;
  /** The page-breadcrumb portal target, rendered after the tabs. */
  trail: ReactNode;
  /** The page-actions portal target, rendered first in the actions slot. */
  pageActions: ReactNode;
  currentHref: string;
  onPinRequested: () => void;
}) {
  const t = useTranslations("nav");
  const pathname = usePathname();
  const section = SECTIONS.find((s) => s.id === active) ?? SECTIONS[0];
  const activeHref = activeSubNavHref(section.tabs, pathname);
  // Inbox counters (global, actionable only) ride in the tab's count pill, amber while they
  // need the operator. Only fetched while the Dashboard section is open.
  const inboxCounts = useInboxCounts(active === "dashboard");
  const items = section.tabs.map((tab) => {
    const count =
      active === "dashboard" ? counterSuffix(tab.id, inboxCounts).replace(/^ · /, "") : "";
    const waiting = count !== "";
    return {
      href: tab.href,
      icon: "icon" in tab ? tab.icon : undefined,
      label: t(`subtab.${section.id}.${tab.id}` as Parameters<typeof t>[0]),
      active: tab.href === activeHref,
      count: count || undefined,
      countTone: waiting ? ("attention" as const) : ("default" as const),
    };
  });
  return (
    <SubNav
      actions={
        <>
          {pageActions}
          {active === "workforce" && (
            <>
              <RecipesStatusChip />
              <RecipesSyncButton />
            </>
          )}
          <PinControl
            currentHref={currentHref}
            onPinRequested={onPinRequested}
            pathname={pathname}
          />
        </>
      }
      items={items}
      linkComponent={NavLink}
      trail={trail}
    />
  );
}

/** Phone navigation: the whole section/sub-page tree in a hamburger sheet. */
function PhoneMenu({ pathname }: { pathname: string }) {
  const t = useTranslations("nav");
  const tShell = useTranslations("shell");
  const activeId = sectionForPath(pathname);
  const sections = SECTIONS.map((section) => {
    const isActive = section.id === activeId;
    const activeHref = isActive ? activeSubNavHref(section.tabs, pathname) : null;
    return {
      id: section.id,
      label: t(section.id),
      href: section.href,
      active: isActive,
      items: section.tabs.map((tab) => ({
        href: tab.href,
        label: t(`subtab.${section.id}.${tab.id}` as Parameters<typeof t>[0]),
        active: tab.href === activeHref,
      })),
    };
  });
  return (
    <MobileMenu
      closeLabel={tShell("menuClose")}
      label={tShell("menu")}
      linkComponent={NavLink}
      sections={sections}
    />
  );
}

/** Live system state feeding the header: the brand knot. */
function useHeaderTrailing() {
  const { data: approvals } = useApprovalsQuery();
  const { runs } = useRunsQuery();
  // System state for the status block and phone brand mark (the desktop logo is static).
  const markState: BrandMarkState =
    approvals?.length || runs.some((r) => r.status === "awaiting-approval" || r.status === "parked")
      ? "blocked"
      : runs.some((r) => r.status === "running")
        ? "working"
        : "idle";

  return {
    markState,
  };
}

/** Pages that skip the content max-width cap (the dashboard is already full-bleed). */
const FULL_WIDTH_PATHS: string[] = [];

function AppShellChrome({ children }: { children: ReactNode }) {
  const t = useTranslations("common");
  const tShell = useTranslations("shell");
  const tNav = useTranslations("nav");
  const pathname = usePathname();
  const { data: autonomy } = useAutonomyQuery();
  const remote = useIsRemoteMode();
  const paused = autonomy?.paused === true;
  const phone = useIsPhone();
  const searchParams = useSearchParams();
  const active = sectionForPath(pathname);
  const trailing = useHeaderTrailing();
  const { ref: headerRef, level } = useHeaderCollapse(trailing.markState);
  const lv: HeaderCollapseLevel = level;
  const needsAttention = trailing.markState === "blocked";
  const approvalSheet = useApprovalSheetParam();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [pinDialogOpen, setPinDialogOpen] = useState(false);
  const { dockOpen, setDockOpen, openCompose } = useChat();
  const [noteOpen, setNoteOpen] = useState(false);
  const [crumbSlot, setCrumbSlot] = useState<HTMLElement | null>(null);
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  const activeTab = activeSubNavTab<SubTabConfig>(
    SECTIONS.find((s) => s.id === active)?.tabs ?? [],
    pathname,
  );
  // A first crumb equal to the tab's href or its prefix just repeats the tab.
  const activeSubHrefs = activeTab ? [activeTab.tab.href, activeTab.prefix] : [];
  useCommandPaletteHotkey(() => setPaletteOpen((o) => !o));
  useSectionHotkeys(NAV_HREFS, !phone);

  const currentHref = pinHrefFor(pathname, searchParams.toString());
  const onPinRequested = () => setPinDialogOpen(true);
  const openNote = () => {
    // With the overlay open (desktop) the note editor docks in its side slot.
    if (dockOpen && !phone) return openCompose({ kind: "note" });
    // Close Zibby so its mic turns off and its Esc listener does not also close the note.
    setDockOpen(false);
    setNoteOpen(true);
  };
  // `display: contents` — the portalled controls join the actions row's own flex
  // gap; an empty slot takes no room. The slot lives in the sub-nav (desktop) or
  // the sub-nav row on both desktop and phone.
  const pageActions = (
    <Stack
      data-testid={AppShellTestId.PageActions}
      ref={setActionsSlot}
      style={{ display: "contents" }}
    />
  );

  return (
    <PageBreadcrumbSlotProvider activeHrefs={activeSubHrefs} element={crumbSlot}>
      <PageActionsSlotProvider element={actionsSlot}>
        <OpenNoteDockProvider value={openNote}>
          <AppFrame
            dock={
              <>
                <NoteDock onClose={() => setNoteOpen(false)} open={noteOpen} />
                {/* Zibby: the overlay assistant (full screen, summoned from anywhere). It owns the
                  chat engine — mounted exactly once, so the app keeps a single SSE stream. */}
                <ZibbyHost />
              </>
            }
            fullBleed={
              pathname === "/dashboard" || (!phone && pathname.startsWith("/knowledge/brain"))
            }
            fullWidth={FULL_WIDTH_PATHS.some((p) => pathname.startsWith(p))}
            header={
              phone ? (
                <MobileToolbar
                  actions={
                    <>
                      <ZibbyModeControl variant="toolbar" />
                      <NewMenu iconOnly onNewNote={openNote} />
                      <NotificationBell />
                    </>
                  }
                  banner={
                    paused
                      ? tShell.rich("pausedBanner", { b: (chunks) => <b>{chunks}</b> })
                      : undefined
                  }
                  bannerAction={
                    paused ? (
                      <ZibbyModeChange
                        renderTrigger={(begin) => (
                          <Button intent="ghost" onClick={begin} size="sm">
                            {tShell("pausedBannerAction")}
                          </Button>
                        )}
                      />
                    ) : undefined
                  }
                  brand={
                    <NavLink aria-label="ZibbyOS" href="/dashboard">
                      <BrandMark live state={trailing.markState} />
                    </NavLink>
                  }
                  leading={<PhoneMenu pathname={pathname} />}
                  title={tNav(active)}
                />
              ) : (
                <AppHeader
                  create={<NewMenu iconOnly={lv >= 2} onNewNote={openNote} />}
                  homeHref="/dashboard"
                  linkComponent={NavLink}
                  machine={<MachineSwitcher />}
                  nav={
                    <SectionNav
                      active={active}
                      attention={needsAttention}
                      iconOnlyInactive={lv >= 2}
                    />
                  }
                  notifications={<NotificationBell />}
                  onSearchClick={() => setPaletteOpen(true)}
                  preferences={<PreferencesMenu />}
                  ref={headerRef}
                  searchCompact={lv >= 1}
                  searchLabel={tShell("search")}
                  zibby={<ZibbyModeControl />}
                />
              )
            }
            notice={<ApiDownNotice />}
            skipLinkLabel={t("skipToContent")}
            stripe={remote}
            subnav={
              pathname.startsWith("/system/settings") ? (
                <SettingsCrumbBar />
              ) : (
                <SectionSubNav
                  active={active}
                  currentHref={currentHref}
                  onPinRequested={onPinRequested}
                  pageActions={pageActions}
                  trail={<div ref={setCrumbSlot} />}
                />
              )
            }
          >
            {children}
            <ApprovalSheet approvalId={approvalSheet.approvalId} onClose={approvalSheet.close} />
            <CommandPaletteHost
              onOpenApproval={approvalSheet.open}
              onOpenChange={setPaletteOpen}
              open={paletteOpen}
            />
            {pinDialogOpen && (
              <PinPageDialog href={currentHref} onClose={() => setPinDialogOpen(false)} />
            )}
          </AppFrame>
        </OpenNoteDockProvider>
      </PageActionsSlotProvider>
    </PageBreadcrumbSlotProvider>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  // Inside the chat's page panel (an iframe) only the page renders — no nav, no second Zibby
  // overlay/chat, no notifier. The providers stay: pages may read them.
  const embedded = useIsEmbedded();
  return (
    <CatalogProvider>
      {/* NewTaskProvider stays the outer provider — see `SectionSubNav`'s
          "+ NEW TASK" action and the retired HUD's own doc history. */}
      <NewTaskProvider>
        <ChatProvider>
          <ZibbyLiveProvider>
            {embedded ? (
              <Container
                as="main"
                data-testid={AppShellTestId.Embedded}
                height="100%"
                id={APP_FRAME_MAIN_CONTENT_ID}
                overflow="auto"
              >
                <Suspense>{children}</Suspense>
              </Container>
            ) : (
              <>
                <ApprovalNotifier />
                <MachineNameDialog />
                <DesktopUpdateHost />
                <Suspense>
                  <AppShellChrome>{children}</AppShellChrome>
                </Suspense>
              </>
            )}
          </ZibbyLiveProvider>
        </ChatProvider>
      </NewTaskProvider>
    </CatalogProvider>
  );
}
