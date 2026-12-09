"use client";

import type { FolderEntry } from "@zibby/contracts";
import {
  Button,
  Container,
  Copyable,
  FolderView,
  type FolderViewMenuItem,
  type FolderViewMode,
  type IconName,
  Pressable,
  Stack,
  Typography,
  ZibbyPanelHeader,
} from "@zibby/design-system";
import { useFormatter, useTranslations } from "next-intl";
import { Fragment, useState } from "react";
import type { OpenFolder } from "../chat/ChatContext";
import {
  usePasteEntriesMutation,
  useRegisterFileMutation,
  useRenameEntryMutation,
} from "../files/mutations";
import { useFolderQuery } from "../files/queries";
import { getDesktopOpenPath } from "../web/desktopWeb";
import { writeDraggedPaths } from "./folderDrag";
import { ZibbyFilePanel } from "./ZibbyFilePanel";

export enum ZibbyFolderPanelTestId {
  Root = "zibby-folder-panel",
  Back = "zibby-folder-panel-back",
  Forward = "zibby-folder-panel-forward",
  Up = "zibby-folder-panel-up",
  Cut = "zibby-folder-panel-cut",
  Copy = "zibby-folder-panel-copy",
  Paste = "zibby-folder-panel-paste",
  Rename = "zibby-folder-panel-rename",
  View = "zibby-folder-panel-view",
  ViewList = "zibby-folder-panel-view-list",
  ViewIcons = "zibby-folder-panel-view-icons",
  /** The full-path copy button next to the breadcrumb is the DS `Copyable` (CopyableTestId.Copy). */
  Path = "zibby-folder-panel-path",
  ActionError = "zibby-folder-panel-action-error",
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

/** What Cut / Copy put aside until a Paste: the paths and whether the paste moves them. */
interface FolderClipboard {
  mode: "copy" | "cut";
  paths: string[];
}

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
  // Survives opening a file from the folder (the browser unmounts) and navigating between folders.
  const [clipboard, setClipboard] = useState<FolderClipboard | null>(null);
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
      clipboard={clipboard}
      full={full}
      key={stop.path}
      onBack={back}
      onClipboardChange={setClipboard}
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
  clipboard,
  onClipboardChange,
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
  clipboard: FolderClipboard | null;
  onClipboardChange: (next: FolderClipboard | null) => void;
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
  const rename = useRenameEntryMutation();
  const paste = usePasteEntriesMutation();
  const openPath = getDesktopOpenPath();
  const [view, setViewState] = useState<FolderViewMode>(readView);
  const [openError, setOpenError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const setView = (mode: FolderViewMode) => {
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
  const errorMessage = errorBodyMessage(error, isError);

  // ---- file operations ----------------------------------------------------------------------
  const failure = (what: "rename" | "paste") => (err: unknown) =>
    setOpenError(
      what === "rename" && errorStatus(err) === 409
        ? t("renameExists")
        : t(what === "rename" ? "renameFailed" : "pasteFailed", {
            reason: errorBodyMessage(err, true) ?? "",
          }),
    );
  const copySelection = (mode: FolderClipboard["mode"]) => {
    if (selected.length === 0) return;
    setOpenError(null);
    onClipboardChange({ mode, paths: selected });
  };
  /** Paste the clipboard into `destination` (the shown folder unless a folder entry says so). */
  const pasteInto = (destination: string) => {
    if (!clipboard || paste.isPending) return;
    setOpenError(null);
    paste.mutate(
      {
        body: {
          mode: clipboard.mode === "cut" ? "move" : "copy",
          sources: clipboard.paths,
          destination,
        },
      },
      {
        onSuccess: (res) => {
          if (clipboard.mode === "cut") onClipboardChange(null);
          setSelected(destination === path ? res.body.items.map((i) => i.to) : []);
        },
        onError: failure("paste"),
      },
    );
  };
  const startRename = (key: string) => {
    setOpenError(null);
    setRenaming(key);
  };
  const commitRename = (key: string, name: string) => {
    setRenaming(null);
    const entry = byPath.get(key);
    if (!entry || name.trim() === "" || name === entry.name) return;
    rename.mutate(
      { body: { path: key, name } },
      {
        onSuccess: (res) => setSelected([res.body.path]),
        onError: failure("rename"),
      },
    );
  };
  const canPaste = clipboard !== null && !paste.isPending;
  const canRename = selected.length === 1 && !rename.isPending;
  const menuItems = (key: string | null): FolderViewMenuItem[] => {
    if (!key) return [{ id: "paste", label: t("paste"), icon: "clipboard", disabled: !canPaste }];
    const entry = byPath.get(key);
    return [
      { id: "rename", label: t("rename"), icon: "edit", disabled: selected.length !== 1 },
      { id: "cut", label: t("cut"), icon: "scissors" },
      { id: "copy", label: t("copy"), icon: "copy" },
      ...(entry?.kind === "dir"
        ? [{ id: "paste", label: t("pasteInto"), icon: "clipboard" as const, disabled: !canPaste }]
        : []),
    ];
  };
  const onMenuSelect = (id: string, key: string | null) => {
    if (id === "rename" && key) startRename(key);
    else if (id === "cut") copySelection("cut");
    else if (id === "copy") copySelection("copy");
    else if (id === "paste") {
      const target = key ? byPath.get(key) : undefined;
      pasteInto(target?.kind === "dir" ? target.path : (listing?.path ?? path));
    }
  };

  const crumbs = listing?.crumbs ?? [];
  const trail =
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
  // The segments navigate; the copy button next to them copies the full absolute path.
  const heading = listing ? (
    <Container data-testid={ZibbyFolderPanelTestId.Path}>
      <Copyable
        copiedLabel={t("pathCopied")}
        copyFailedLabel={t("pathCopyFailed")}
        copyLabel={t("copyPath")}
        reveal="always"
        text={listing.path}
      >
        {trail}
      </Copyable>
    </Container>
  ) : (
    trail
  );

  const iconButton = (
    testId: ZibbyFolderPanelTestId,
    icon: IconName,
    label: string,
    onClick: (() => void) | undefined,
    pressed?: boolean,
  ) => (
    <Button
      aria-label={label}
      aria-pressed={pressed}
      data-testid={testId}
      disabled={!onClick}
      icon={icon}
      intent={pressed ? "secondary" : "ghost"}
      onClick={onClick}
      size="sm"
      title={label}
    />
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
          meta={listing ? <span>{t("count", { count: listing.entries.length })}</span> : undefined}
          onClose={onClose}
          onToggleFull={onToggleFull}
          title={heading}
        >
          <Stack align="center" direction="row" gap="50">
            {iconButton(
              ZibbyFolderPanelTestId.Back,
              "arrowLeft",
              t("back"),
              canBack ? onBack : undefined,
            )}
            {iconButton(
              ZibbyFolderPanelTestId.Forward,
              "arrow",
              t("forward"),
              canForward ? onForward : undefined,
            )}
            {iconButton(ZibbyFolderPanelTestId.Up, "arrowUp", t("up"), up)}
            <Container width="8px" />
            {iconButton(
              ZibbyFolderPanelTestId.Cut,
              "scissors",
              t("cut"),
              selected.length > 0 ? () => copySelection("cut") : undefined,
            )}
            {iconButton(
              ZibbyFolderPanelTestId.Copy,
              "copy",
              t("copy"),
              selected.length > 0 ? () => copySelection("copy") : undefined,
            )}
            {iconButton(
              ZibbyFolderPanelTestId.Paste,
              "clipboard",
              t("paste"),
              canPaste ? () => pasteInto(listing?.path ?? path) : undefined,
            )}
            {iconButton(
              ZibbyFolderPanelTestId.Rename,
              "edit",
              t("rename"),
              canRename && selected[0] ? () => startRename(selected[0]!) : undefined,
            )}
            <Container grow />
            <Stack
              align="center"
              data-testid={ZibbyFolderPanelTestId.View}
              direction="row"
              gap="25"
            >
              {iconButton(
                ZibbyFolderPanelTestId.ViewList,
                "list",
                t("viewList"),
                () => setView("list"),
                view === "list",
              )}
              {iconButton(
                ZibbyFolderPanelTestId.ViewIcons,
                "grid",
                t("viewIcons"),
                () => setView("icons"),
                view === "icons",
              )}
            </Stack>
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
                cut={clipboard?.mode === "cut" ? clipboard.paths : []}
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
                menuItems={menuItems}
                modifiedLabel={t("modified")}
                nameLabel={t("name")}
                onCopy={() => copySelection("copy")}
                onCut={() => copySelection("cut")}
                onEntryDragStart={(keys, dataTransfer) =>
                  writeDraggedPaths(
                    dataTransfer,
                    keys.flatMap((k) => {
                      const entry = byPath.get(k);
                      return entry ? [{ path: entry.path, kind: entry.kind }] : [];
                    }),
                  )
                }
                onMenuSelect={onMenuSelect}
                onOpen={(key) => {
                  const entry = byPath.get(key);
                  if (entry) open(entry);
                }}
                onPaste={() => pasteInto(listing.path)}
                onRename={commitRename}
                onRenameCancel={() => setRenaming(null)}
                onRenameRequest={startRename}
                onSelectionChange={setSelected}
                onUp={up}
                renameLabel={t("renameField")}
                renamingKey={renaming}
                selected={selected}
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

/** HTTP status of a thrown ts-rest response, if any. */
function errorStatus(error: unknown): number | undefined {
  return error && typeof error === "object" && "status" in error && typeof error.status === "number"
    ? error.status
    : undefined;
}

/** The server's `{ message }` of a thrown ts-rest response, if any. */
function errorBodyMessage(error: unknown, isError: boolean): string | undefined {
  return isError && error && typeof error === "object" && "body" in error
    ? (error.body as { message?: string } | undefined)?.message
    : undefined;
}
