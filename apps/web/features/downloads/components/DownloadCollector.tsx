"use client";

import { type DragEvent, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import {
  type CollectorEntry,
  type CollectorToBatch,
  MAX_BATCH_ITEMS,
  type CollectorPackage as Package,
} from "@zibby/contracts";
import {
  Button,
  Card,
  Checkbox,
  ConfirmDeleteButton,
  Container,
  Divider,
  EmptyState,
  IndentRail,
  Stack,
  Typography,
} from "@zibby/design-system";
import { apiErrorStatus } from "../../../state/apiErrorStatus";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { useSystemConfigQuery } from "../../system";
import { DirectoryPickerField } from "../../web/components/DirectoryPickerField";
import { blocksOf, dropBefore, selectedBlocks, stepOrder } from "../collectorOrder";
import { isFolderRefusal } from "../folderRefusal";
import {
  useClearCollectorMutation,
  useCollectorToBatchMutation,
  useCreateCollectorPackageMutation,
  useMoveCollectorEntriesMutation,
  usePatchCollectorPackageMutation,
  useRemoveCollectorEntriesMutation,
  useReorderCollectorMutation,
  useSetCollectorDestinationMutation,
} from "../mutations";
import { useDownloadCollectorQuery } from "../queries";
import { CollectorEditDialog } from "./CollectorEditDialog";
import { CollectorPackage } from "./CollectorPackage";
import { CollectorRow } from "./CollectorRow";

export enum DownloadCollectorTestId {
  Root = "download-collector",
  Empty = "download-collector-empty",
  SelectAll = "download-collector-select-all",
  SelectFirst = "download-collector-select-first",
  Destination = "download-collector-destination",
  Group = "download-collector-group",
  Add = "download-collector-add",
  Remove = "download-collector-remove",
  Clear = "download-collector-clear",
  Problem = "download-collector-problem",
  Count = "download-collector-count",
  Full = "download-collector-full",
}

/** What the ⋯ dialog edits. */
type Editing =
  | { kind: "name"; pkg: Package }
  | { kind: "destination"; packageId: string; initial: string }
  | { kind: "destination"; entryId: string; initial: string; inPackage: boolean };

/**
 * What is being dragged: links in displayed order. `whole` holds the ids that move as part of a whole package
 * (a dragged package header, or packages picked in full); such links keep their package wherever they land.
 */
interface Dragged {
  ids: string[];
  whole: ReadonlySet<string>;
}

/**
 * The batches for adding `selected` (in displayed order): one per effective destination (the link's own, else
 * its package's) and package, so what each row shows is where it goes. `folder` (the toolbar field) applies only
 * to links without an effective destination; empty leaves them to the default folder.
 */
export function batchesOf(
  selected: readonly CollectorEntry[],
  packages: readonly Package[],
  folder: string,
): CollectorToBatch[] {
  const groups = new Map<string, CollectorToBatch>();
  for (const e of selected) {
    const pkg = packages.find((p) => p.id === e.packageId);
    const where = e.destination ?? pkg?.destination ?? folder;
    const key = JSON.stringify([where, pkg?.id ?? null]);
    const group = groups.get(key);
    if (group) group.ids.push(e.id);
    else
      groups.set(key, {
        ids: [e.id],
        ...(pkg ? { title: pkg.name } : {}),
        ...(where ? { destination: where } : {}),
      });
  }
  return [...groups.values()];
}

/**
 * The link collector: links of supported services the desktop app caught on the clipboard or the operator
 * pasted, waiting to be added to downloads. Links are grouped into packages (one destination each) and
 * ordered by drag and drop or the ⋯ menu; the topmost is downloaded first. Adding (the toolbar button or a
 * row's "+") puts them at the end of the download queue at once. Links are remote-controlled text: only
 * http(s) ones become anchors, nothing is rendered as markup.
 */
export function DownloadCollector() {
  const t = useTranslations("downloads.collector");
  const tApprovals = useTranslations("approvals");
  const { data: config } = useSystemConfigQuery();
  const watching = config?.downloadClipboardWatch === true;
  const collector = useDownloadCollectorQuery();
  const toBatch = useCollectorToBatchMutation();
  const remove = useRemoveCollectorEntriesMutation();
  const clear = useClearCollectorMutation();
  const reorder = useReorderCollectorMutation();
  const createPackage = useCreateCollectorPackageMutation();
  const patchPackage = usePatchCollectorPackageMutation();
  const move = useMoveCollectorEntriesMutation();
  const setDestinationOf = useSetCollectorDestinationMutation();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [destination, setDestination] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [adding, setAdding] = useState(false);
  const dragged = useRef<Dragged | null>(null);

  const entries = collector.data?.entries ?? [];
  const packages = collector.data?.packages ?? [];
  const byId = new Map(entries.map((e) => [e.id, e]));
  const packageOf = (id: string | undefined) =>
    id === undefined ? undefined : packages.find((p) => p.id === id);
  const fallbackDir = config?.defaultDownloadDir ?? t("defaultDestination");

  const max = collector.data?.max ?? 0;
  const isFull = max > 0 && entries.length >= max;
  const selected = entries.filter((e) => picked.has(e.id));
  const allSelected = entries.length > 0 && selected.length === entries.length;
  const tooMany = selected.length > MAX_BATCH_ITEMS;
  const loadProblem = collector.isError
    ? isOperatorTokenError(collector.error)
      ? tApprovals("operatorTokenMissing")
      : t("failed")
    : null;
  const problem = tooMany ? t("tooMany", { max: MAX_BATCH_ITEMS }) : (failure ?? loadProblem);

  const failed = (error: unknown) => {
    const status = apiErrorStatus(error);
    setFailure(
      isOperatorTokenError(error)
        ? tApprovals("operatorTokenMissing")
        : status === 404
          ? t("gone")
          : status === 409
            ? t("notPrimary")
            : status === 422
              ? t(isFolderRefusal(error) ? "folderRefused" : "refused")
              : t("failed"),
    );
  };
  const ok = () => setFailure(null);
  const done = () => {
    setFailure(null);
    setPicked(new Set());
  };
  const toggle = (id: string, next: boolean) =>
    setPicked((current) => {
      const changed = new Set(current);
      if (next) changed.add(id);
      else changed.delete(id);
      return changed;
    });
  const busy =
    [toBatch, remove, clear, reorder, createPackage, patchPackage, move, setDestinationOf].some(
      (m) => m.isPending,
    ) || adding;

  const removeIds = (ids: string[]) => {
    setFailure(null);
    remove.mutate(
      { body: { ids } },
      {
        onSuccess: () => {
          setFailure(null);
          setPicked((current) => new Set([...current].filter((id) => !ids.includes(id))));
        },
        onError: failed,
      },
    );
  };
  const ungroup = (ids: string[]) => {
    setFailure(null);
    move.mutate({ body: { ids, packageId: null } }, { onSuccess: ok, onError: failed });
  };
  const reorderTo = (ids: string[] | null) => {
    if (ids) reorder.mutate({ body: { ids } }, { onSuccess: ok, onError: failed });
  };
  /** Adds `list` to the end of the download queue; only its own ids leave the selection. */
  const addEntries = async (list: readonly CollectorEntry[]) => {
    setFailure(null);
    setAdding(true);
    try {
      // One batch per group, in displayed order, so the topmost still downloads first.
      for (const body of batchesOf(list, packages, destination.trim())) {
        await toBatch.mutateAsync({ body });
      }
      const added = new Set(list.map((e) => e.id));
      setPicked((current) => new Set([...current].filter((id) => !added.has(id))));
    } catch (error) {
      failed(error);
    } finally {
      setAdding(false);
    }
  };
  const groupSelected = () => {
    setFailure(null);
    createPackage.mutate(
      { body: { ids: selected.map((e) => e.id) } },
      { onSuccess: done, onError: failed },
    );
  };
  const save = (value: string | null) => {
    if (!editing) return;
    const closed = {
      onSuccess: () => {
        setEditing(null);
        setFailure(null);
      },
      onError: failed,
    };
    if (editing.kind === "name") {
      if (value)
        patchPackage.mutate({ params: { id: editing.pkg.id }, body: { name: value } }, closed);
    } else if ("packageId" in editing) {
      patchPackage.mutate(
        { params: { id: editing.packageId }, body: { destination: value } },
        closed,
      );
    } else {
      setDestinationOf.mutate({ body: { ids: [editing.entryId], destination: value } }, closed);
    }
  };

  // Drag and drop: dropping onto a link puts the dragged links before it (joining its package, or leaving
  // theirs, when it sits elsewhere); dropping links onto a package header moves them into that package.
  // A drag that carries whole packages is a block move: it lands between top-level blocks, its packages
  // stay packages, and any other link in it ends up loose.
  /** A picked row or package drags the whole selection; otherwise just itself. */
  const draggedFrom = (own: string[], ownWhole: boolean, isPicked: boolean): Dragged => {
    if (!isPicked) return { ids: own, whole: new Set(ownWhole ? own : []) };
    const blocks = selectedBlocks(entries, picked);
    return {
      ids: blocks.flatMap((b) => b.ids),
      whole: new Set(blocks.flatMap((b) => (b.packageId ? b.ids : []))),
    };
  };
  const dropBlocks = (source: Dragged, before: string | undefined) => {
    const order = before ? dropBefore(entries, source.ids, before) : null;
    if (!order) return;
    const unpack = source.ids.filter(
      (id) => !source.whole.has(id) && byId.get(id)?.packageId !== undefined,
    );
    if (unpack.length === 0) return reorderTo(order);
    setFailure(null);
    move.mutate(
      { body: { ids: unpack, packageId: null } },
      { onSuccess: () => reorderTo(order), onError: failed },
    );
  };
  const over = (e: DragEvent) => {
    if (!dragged.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  };
  const take = (e: DragEvent): Dragged | null => {
    e.preventDefault();
    e.stopPropagation();
    const source = dragged.current;
    dragged.current = null;
    return source;
  };
  /** The package's first link that is not itself being dragged (the spot a block lands before). */
  const firstOf = (packageId: string, moving: readonly string[] = []) =>
    entries.find((e) => e.packageId === packageId && !moving.includes(e.id))?.id;
  const dropOnEntry = (e: DragEvent, target: CollectorEntry) => {
    const source = take(e);
    if (!source) return;
    if (source.whole.size > 0) {
      // Packages never nest: a block lands before the package the target sits in.
      return dropBlocks(
        source,
        target.packageId ? firstOf(target.packageId, source.ids) : target.id,
      );
    }
    const order = dropBefore(entries, source.ids, target.id);
    if (!order) return;
    const group = target.packageId ?? null;
    const regroup = entries.some(
      (x) => source.ids.includes(x.id) && (x.packageId ?? null) !== group,
    );
    if (!regroup) return reorderTo(order);
    setFailure(null);
    move.mutate(
      { body: { ids: source.ids, packageId: group } },
      { onSuccess: () => reorderTo(order), onError: failed },
    );
  };
  const dropOnPackage = (e: DragEvent, pkg: Package) => {
    const source = take(e);
    if (!source) return;
    if (source.whole.size > 0) return dropBlocks(source, firstOf(pkg.id, source.ids));
    if (source.ids.every((id) => byId.get(id)?.packageId === pkg.id)) return;
    setFailure(null);
    move.mutate(
      { body: { ids: source.ids, packageId: pkg.id } },
      { onSuccess: ok, onError: failed },
    );
  };
  const endDrag = () => {
    dragged.current = null;
  };

  const row = (entry: CollectorEntry) => {
    const pkg = packageOf(entry.packageId);
    // Inside a package a row names its folder only when it differs from the package's.
    const where = entry.destination ?? pkg?.destination;
    return (
      <CollectorRow
        canMoveDown={stepOrder(entries, entry.id, 1) !== null}
        canMoveUp={stepOrder(entries, entry.id, -1) !== null}
        destination={
          pkg
            ? where !== pkg.destination
              ? (where ?? fallbackDir)
              : undefined
            : (where ?? fallbackDir)
        }
        disabled={busy}
        entry={entry}
        key={entry.id}
        onAdd={() => void addEntries([entry])}
        onChangeDestination={() =>
          setEditing({
            kind: "destination",
            entryId: entry.id,
            initial: entry.destination ?? "",
            inPackage: pkg !== undefined,
          })
        }
        onDragEnd={endDrag}
        onDragOver={over}
        onDragStart={() => {
          dragged.current = draggedFrom([entry.id], false, picked.has(entry.id));
        }}
        onDrop={(e) => dropOnEntry(e, entry)}
        onMoveDown={() => reorderTo(stepOrder(entries, entry.id, 1))}
        onMoveUp={() => reorderTo(stepOrder(entries, entry.id, -1))}
        onPick={(next) => toggle(entry.id, next)}
        onRemove={() => removeIds([entry.id])}
        picked={picked.has(entry.id)}
      />
    );
  };

  return (
    <Stack data-testid={DownloadCollectorTestId.Root} direction="col" gap="125">
      <Stack direction="col" gap="25">
        <Typography type="h2">{t("title")}</Typography>
        <Typography type="note" variant="tertiary">
          {t("hint")}
        </Typography>
        {max > 0 ? (
          <Typography
            data-testid={DownloadCollectorTestId.Count}
            size="sm"
            type="note"
            variant="tertiary"
          >
            {t("count", { count: entries.length, max })}
          </Typography>
        ) : null}
        {isFull ? (
          <Typography
            data-testid={DownloadCollectorTestId.Full}
            role="status"
            size="sm"
            tone="warn"
            type="note"
          >
            {t("full")}
          </Typography>
        ) : null}
      </Stack>
      {entries.length === 0 ? (
        <EmptyState
          data-testid={DownloadCollectorTestId.Empty}
          size="inline"
          title={t(watching ? "empty" : "emptyOff")}
        />
      ) : (
        <Card background="panel" borderTone="line-2" radius="xl">
          <Container padding={["125", "150"]}>
            <Stack direction="col" gap="125">
              <Stack wrap align="center" direction="row" gap="150">
                <span data-testid={DownloadCollectorTestId.SelectAll}>
                  <Checkbox
                    checked={allSelected}
                    disabled={busy}
                    label={t("selectAll", { count: entries.length })}
                    onChange={(next) => setPicked(new Set(next ? entries.map((e) => e.id) : []))}
                    size="sm"
                  />
                </span>
                {entries.length > MAX_BATCH_ITEMS ? (
                  <Button
                    data-testid={DownloadCollectorTestId.SelectFirst}
                    disabled={busy}
                    intent="ghost"
                    onClick={() =>
                      setPicked(new Set(entries.slice(0, MAX_BATCH_ITEMS).map((e) => e.id)))
                    }
                    size="sm"
                  >
                    {t("selectFirst", { max: MAX_BATCH_ITEMS })}
                  </Button>
                ) : null}
                <Typography size="sm" type="note" variant="tertiary">
                  {t("selected", { count: selected.length })}
                </Typography>
              </Stack>
              <Stack as="ul" direction="col" gap="100">
                {blocksOf(entries).map((ids, i) => {
                  const first = byId.get(ids[0] ?? "");
                  if (!first) return null;
                  const pkg = packageOf(first.packageId);
                  const members = ids.flatMap((id) => byId.get(id) ?? []);
                  const wholePicked = ids.every((id) => picked.has(id));
                  return (
                    <Stack as="li" direction="col" gap="100" key={pkg?.id ?? first.id}>
                      {i > 0 && <Divider />}
                      {pkg ? (
                        <>
                          <CollectorPackage
                            addDisabled={members.length > MAX_BATCH_ITEMS}
                            count={members.length}
                            destination={pkg.destination ?? fallbackDir}
                            disabled={busy}
                            onAdd={() => void addEntries(members)}
                            onChangeDestination={() =>
                              setEditing({
                                kind: "destination",
                                packageId: pkg.id,
                                initial: pkg.destination ?? "",
                              })
                            }
                            onDragEnd={endDrag}
                            onDragOver={over}
                            onDragStart={() => {
                              dragged.current = draggedFrom(ids, true, wholePicked);
                            }}
                            onDrop={(e) => dropOnPackage(e, pkg)}
                            onPick={(next) =>
                              setPicked((current) => {
                                const changed = new Set(current);
                                for (const id of ids) {
                                  if (next) changed.add(id);
                                  else changed.delete(id);
                                }
                                return changed;
                              })
                            }
                            onRename={() => setEditing({ kind: "name", pkg })}
                            onUngroup={() => ungroup(ids)}
                            picked={wholePicked}
                            pkg={pkg}
                          />
                          <IndentRail>
                            <Stack direction="col" gap="100">
                              {members.map(row)}
                            </Stack>
                          </IndentRail>
                        </>
                      ) : (
                        members.map(row)
                      )}
                    </Stack>
                  );
                })}
              </Stack>
              <Divider />
              <span data-testid={DownloadCollectorTestId.Destination}>
                <DirectoryPickerField
                  clearable
                  hint={t("destinationHint")}
                  label={t("destination")}
                  onChange={setDestination}
                  value={destination}
                />
              </span>
              <Stack wrap align="center" direction="row" gap="100">
                <Button
                  data-testid={DownloadCollectorTestId.Add}
                  disabled={selected.length === 0 || tooMany || busy}
                  intent="primary"
                  loading={adding}
                  onClick={() => void addEntries(selected)}
                  size="sm"
                >
                  {t("add")}
                </Button>
                <Button
                  data-testid={DownloadCollectorTestId.Group}
                  disabled={selected.length < 2 || busy}
                  intent="ghost"
                  onClick={groupSelected}
                  size="sm"
                >
                  {t("group")}
                </Button>
                <Button
                  data-testid={DownloadCollectorTestId.Remove}
                  disabled={selected.length === 0 || busy}
                  intent="ghost"
                  onClick={() => removeIds(selected.map((e) => e.id))}
                  size="sm"
                >
                  {t("remove")}
                </Button>
                <span data-testid={DownloadCollectorTestId.Clear}>
                  <ConfirmDeleteButton
                    confirmLabel={t("clearConfirm")}
                    disabled={busy}
                    label={t("clear")}
                    onConfirm={() =>
                      clear.mutate({ body: {} }, { onSuccess: done, onError: failed })
                    }
                  />
                </span>
              </Stack>
            </Stack>
          </Container>
        </Card>
      )}
      {problem ? (
        <Typography
          wrapAnywhere
          data-testid={DownloadCollectorTestId.Problem}
          role="alert"
          size="sm"
          tone="bad"
          type="note"
        >
          {problem}
        </Typography>
      ) : null}
      {editing ? (
        <CollectorEditDialog
          busy={patchPackage.isPending || setDestinationOf.isPending}
          inPackage={"inPackage" in editing && editing.inPackage}
          initial={editing.kind === "name" ? editing.pkg.name : editing.initial}
          kind={editing.kind}
          onClose={() => setEditing(null)}
          onSave={save}
        />
      ) : null}
    </Stack>
  );
}
