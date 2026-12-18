"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { MAX_BATCH_ITEMS } from "@zibby/contracts";
import {
  Button,
  Card,
  Checkbox,
  ConfirmDeleteButton,
  Container,
  Divider,
  EmptyState,
  Stack,
  Typography,
} from "@zibby/design-system";
import { apiErrorStatus } from "../../../state/apiErrorStatus";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { useSystemConfigQuery } from "../../system";
import { isFolderRefusal } from "../folderRefusal";
import {
  useClearCollectorMutation,
  useCollectorToBatchMutation,
  useRemoveCollectorEntriesMutation,
} from "../mutations";
import { useDownloadCollectorQuery, useDownloadProvidersQuery } from "../queries";
import { ProviderIcon } from "./ProviderIcon";
import { DirectoryPickerField } from "../../web/components/DirectoryPickerField";

export enum DownloadCollectorTestId {
  Root = "download-collector",
  Empty = "download-collector-empty",
  Entry = "download-collector-entry",
  SelectAll = "download-collector-select-all",
  SelectFirst = "download-collector-select-first",
  Destination = "download-collector-destination",
  Add = "download-collector-add",
  Remove = "download-collector-remove",
  Clear = "download-collector-clear",
  Problem = "download-collector-problem",
  Count = "download-collector-count",
  Full = "download-collector-full",
}

/**
 * The link collector: links of supported services the desktop app caught on the clipboard, waiting to be
 * added to downloads in bulk. Adding goes through the same create flow as pasted links (a proposal the
 * operator then approves), so folder and approval work exactly as there. Links are remote-controlled text
 * and render as text only.
 */
export function DownloadCollector() {
  const t = useTranslations("downloads.collector");
  const tApprovals = useTranslations("approvals");
  const locale = useLocale();
  const { data: config } = useSystemConfigQuery();
  const watching = config?.downloadClipboardWatch === true;
  const collector = useDownloadCollectorQuery();
  const { data: providers = [] } = useDownloadProvidersQuery();
  const toBatch = useCollectorToBatchMutation();
  const remove = useRemoveCollectorEntriesMutation();
  const clear = useClearCollectorMutation();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [destination, setDestination] = useState("");
  const [failure, setFailure] = useState<string | null>(null);

  const entries = collector.data?.entries ?? [];
  if (entries.length === 0 && !watching) return null;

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

  const addSelected = () => {
    setFailure(null);
    const folder = destination.trim();
    toBatch.mutate(
      { body: { ids: selected.map((e) => e.id), ...(folder ? { destination: folder } : {}) } },
      { onSuccess: done, onError: failed },
    );
  };
  const removeSelected = () => {
    setFailure(null);
    remove.mutate(
      { body: { ids: selected.map((e) => e.id) } },
      { onSuccess: done, onError: failed },
    );
  };
  const busy = toBatch.isPending || remove.isPending || clear.isPending;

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
        <EmptyState data-testid={DownloadCollectorTestId.Empty} size="inline" title={t("empty")} />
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
                {entries.map((entry, i) => {
                  const provider = providers.find((p) => p.id === entry.providerId);
                  const when = new Date(entry.capturedAt).toLocaleString(locale, {
                    dateStyle: "short",
                    timeStyle: "short",
                  });
                  return (
                    <Stack as="li" direction="col" gap="100" key={entry.id}>
                      {i > 0 && <Divider />}
                      <Stack
                        align="start"
                        data-testid={`${DownloadCollectorTestId.Entry}-${entry.id}`}
                        direction="row"
                        gap="100"
                      >
                        <Checkbox
                          checked={picked.has(entry.id)}
                          disabled={busy}
                          label={entry.url}
                          onChange={(next) => toggle(entry.id, next)}
                          size="sm"
                        />
                        <Container grow minW0>
                          <Stack direction="col" gap="25">
                            <Typography wrapAnywhere size="sm" type="note">
                              {entry.url}
                            </Typography>
                            <Stack align="center" direction="row" gap="75">
                              <ProviderIcon providerId={entry.providerId} />
                              <Typography size="sm" type="note" variant="tertiary">
                                {`${provider?.name ?? entry.providerId} · ${t("capturedAt", { time: when })}`}
                              </Typography>
                            </Stack>
                          </Stack>
                        </Container>
                      </Stack>
                    </Stack>
                  );
                })}
              </Stack>
              <Divider />
              <span data-testid={DownloadCollectorTestId.Destination}>
                <DirectoryPickerField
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
                  loading={toBatch.isPending}
                  onClick={addSelected}
                  size="sm"
                >
                  {t("add")}
                </Button>
                <Button
                  data-testid={DownloadCollectorTestId.Remove}
                  disabled={selected.length === 0 || busy}
                  intent="ghost"
                  onClick={removeSelected}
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
    </Stack>
  );
}
