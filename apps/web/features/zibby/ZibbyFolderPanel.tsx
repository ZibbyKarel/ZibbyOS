"use client";

import type { FolderEntry } from "@zibby/contracts";
import {
  Button,
  Container,
  FolderView,
  type FolderViewMode,
  Pressable,
  SegmentedControl,
  Stack,
  Typography,
  ZibbyPanelHeader,
} from "@zibby/design-system";
import { useFormatter, useTranslations } from "next-intl";
import { Fragment, useState } from "react";
import type { OpenFolder } from "../chat/ChatContext";
import { useRegisterFileMutation } from "../files/mutations";
import { useFolderQuery } from "../files/queries";
import { getDesktopOpenPath } from "../web/desktopWeb";
import { ZibbyFilePanel } from "./ZibbyFilePanel";

export enum ZibbyFolderPanelTestId {
  Root = "zibby-folder-panel",
  Back = "zibby-folder-panel-back",
  Forward = "zibby-folder-panel-forward",
  Up = "zibby-folder-panel-up",
  View = "zibby-folder-panel-view",
  /** Suffixed with the crumb's path. */
  Crumb = "zibby-folder-panel-crumb",
  Error = "zibby-folder-panel-error",
  OpenError = "zibby-folder-panel-open-error",
  Truncated = "zibby-folder-panel-truncated",
}

export interface ZibbyFolderPanelProps {
  folder: OpenFolder;
  full: boolean;
  onToggleFull: () => void;
  onClose: () => void;
}

/** One stop in the panel's history: a folder, or a file opened from it. */
type Stop = { type: "dir"; path: string } | { type: "file"; fileId: string; path: string };

/** localStorage key the list / icons choice survives under. */
const VIEW_KEY = "zibby.folder.view";

function readView(): FolderViewMode {
  try {
    return window.localStorage.getItem(VIEW_KEY) === "icons" ? "icons" : "list";
  } catch {
    return "list";
  }
}

/**
 * The chat side panel's "Finder" (todo-28): a folder the agent showed (`show_folder`) or the
 * operator opened, browsable within the home directory. Back / Forward walk the panel's own
 * history (folders and files opened from them), Up goes to the parent. An openable file opens
 * inside this panel (so Back returns to the folder); any other file opens in its default app
 * through the desktop bridge (disabled in a plain browser).
 */
export function ZibbyFolderPanel({ folder, full, onToggleFull, onClose }: ZibbyFolderPanelProps) {
  const [history, setHistory] = useState<{ stops: Stop[]; index: number }>({
    stops: [{ type: "dir", path: folder.path }],
    index: 0,
  });
  const stop = history.stops[history.index] ?? { type: "dir", path: folder.path };
  const go = (next: Stop) =>
    setHistory((h) => ({ stops: [...h.stops.slice(0, h.index + 1), next], index: h.index + 1 }));
  const back = () => setHistory((h) => ({ ...h, index: Math.max(0, h.index - 1) }));
  const forward = () =>
    setHistory((h) => ({ ...h, index: Math.min(h.stops.length - 1, h.index + 1) }));

  if (stop.type === "file") {
    return (
      <ZibbyFilePanel
        file={{ fileId: stop.fileId, path: stop.path }}
        full={full}
        key={stop.fileId}
        onBack={back}
        onClose={onClose}
        onToggleFull={onToggleFull}
      />
    );
  }
  return (
    <FolderBrowser
      canBack={history.index > 0}
      canForward={history.index < history.stops.length - 1}
      full={full}
      onBack={back}
      onClose={onClose}
      onForward={forward}
      onGo={go}
      onToggleFull={onToggleFull}
      path={stop.path}
      title={history.index === 0 ? folder.title : undefined}
    />
  );
}

function FolderBrowser({
  path,
  title,
  canBack,
  canForward,
  onBack,
  onForward,
  onGo,
  full,
  onToggleFull,
  onClose,
}: {
  path: string;
  title?: string;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onGo: (next: Stop) => void;
  full: boolean;
  onToggleFull: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("zibby.folder.panel");
  const tKind = useTranslations("zibby.panelKind");
  const format = useFormatter();
  const { data: listing, isError, error } = useFolderQuery(path);
  const register = useRegisterFileMutation();
  const openPath = getDesktopOpenPath();
  const [view, setViewState] = useState<FolderViewMode>(readView);
  const [openError, setOpenError] = useState<string | null>(null);
  const setView = (next: string) => {
    const mode: FolderViewMode = next === "icons" ? "icons" : "list";
    setViewState(mode);
    try {
      window.localStorage.setItem(VIEW_KEY, mode);
    } catch {
      // Storage unavailable — the choice still applies, it just won't survive a reload.
    }
  };
  const up = listing?.parent ? () => onGo({ type: "dir", path: listing.parent! }) : undefined;

  const open = (entry: FolderEntry) => {
    setOpenError(null);
    if (entry.kind === "dir") return onGo({ type: "dir", path: entry.path });
    if (entry.openable) {
      return register.mutate(
        { body: { path: entry.path } },
        {
          onSuccess: (res) => onGo({ type: "file", fileId: res.body.fileId, path: res.body.path }),
          onError: () => setOpenError(t("openFailed")),
        },
      );
    }
    if (!openPath) return;
    void openPath(entry.path).then(
      (err) => setOpenError(err ? t("openInAppFailed", { reason: err }) : null),
      () => setOpenError(t("openInAppFailed", { reason: "" })),
    );
  };
  const byPath = new Map((listing?.entries ?? []).map((e) => [e.path, e]));
  const errorMessage =
    isError && error && typeof error === "object" && "body" in error
      ? (error.body as { message?: string } | undefined)?.message
      : undefined;

  const crumbs = listing?.crumbs ?? [];
  const heading =
    crumbs.length > 0 ? (
      <Stack wrap align="center" direction="row" gap="50">
        {crumbs.map((c, i) => (
          <Fragment key={c.path}>
            {i > 0 && (
              <Typography as="span" type="note" variant="tertiary">
                /
              </Typography>
            )}
            {i === crumbs.length - 1 ? (
              <span aria-current="page">{c.name}</span>
            ) : (
              <Pressable
                data-testid={`${ZibbyFolderPanelTestId.Crumb}-${c.path}`}
                onClick={() => onGo({ type: "dir", path: c.path })}
                underline="hover"
              >
                {c.name}
              </Pressable>
            )}
          </Fragment>
        ))}
      </Stack>
    ) : (
      path.split("/").pop() || path
    );

  return (
    <Container data-testid={ZibbyFolderPanelTestId.Root} height="100%">
      <Stack fill direction="col" gap="0">
        <ZibbyPanelHeader
          closeLabel={t("close")}
          full={full}
          fullLabel={full ? t("backToChat") : t("full")}
          icon="folder"
          id={title}
          kind={tKind("folder")}
          meta={
            listing ? (
              <span>
                {listing.path} · {t("count", { count: listing.entries.length })}
              </span>
            ) : (
              <span>{path}</span>
            )
          }
          onClose={onClose}
          onToggleFull={onToggleFull}
          title={heading}
        >
          <Stack align="center" direction="row" gap="75">
            <Button
              data-testid={ZibbyFolderPanelTestId.Back}
              disabled={!canBack}
              intent="ghost"
              onClick={onBack}
              size="sm"
            >
              {t("back")}
            </Button>
            <Button
              data-testid={ZibbyFolderPanelTestId.Forward}
              disabled={!canForward}
              intent="ghost"
              onClick={onForward}
              size="sm"
            >
              {t("forward")}
            </Button>
            <Button
              data-testid={ZibbyFolderPanelTestId.Up}
              disabled={!up}
              intent="ghost"
              onClick={up}
              size="sm"
            >
              {t("up")}
            </Button>
            <Container grow />
            <Container data-testid={ZibbyFolderPanelTestId.View}>
              <SegmentedControl
                ariaLabel={t("view")}
                items={[
                  { value: "list", label: t("viewList") },
                  { value: "icons", label: t("viewIcons") },
                ]}
                onChange={setView}
                size="sm"
                value={view}
              />
            </Container>
          </Stack>
        </ZibbyPanelHeader>
        <Container grow minHeight="0" overflow="auto" padding={["50", "100", "100", "100"]}>
          <Stack direction="col" gap="75">
            {isError && (
              <Typography
                data-testid={ZibbyFolderPanelTestId.Error}
                size="sm"
                tone="bad"
                type="note"
              >
                {errorMessage ?? t("loadFailed")}
              </Typography>
            )}
            {openError && (
              <Typography
                data-testid={ZibbyFolderPanelTestId.OpenError}
                size="xs"
                tone="bad"
                type="note"
              >
                {openError}
              </Typography>
            )}
            {listing && (
              <FolderView
                ariaLabel={listing.path}
                emptyText={t("empty")}
                entries={listing.entries.map((e) => ({
                  key: e.path,
                  name: e.name,
                  kind: e.kind,
                  size: e.size,
                  modified: format.dateTime(new Date(e.modified), {
                    dateStyle: "short",
                    timeStyle: "short",
                  }),
                  disabled: e.kind === "file" && !e.openable && !openPath,
                  hint:
                    e.kind === "file" && !e.openable
                      ? openPath
                        ? t("opensInApp")
                        : t("desktopOnly")
                      : undefined,
                }))}
                modifiedLabel={t("modified")}
                nameLabel={t("name")}
                onOpen={(key) => {
                  const entry = byPath.get(key);
                  if (entry) open(entry);
                }}
                onUp={up}
                sizeLabel={t("size")}
                view={view}
              />
            )}
            {listing?.truncated && (
              <Typography
                data-testid={ZibbyFolderPanelTestId.Truncated}
                size="xs"
                type="note"
                variant="tertiary"
              >
                {t("truncated")}
              </Typography>
            )}
          </Stack>
        </Container>
      </Stack>
    </Container>
  );
}
