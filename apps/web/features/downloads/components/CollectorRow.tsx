"use client";

import type { DragEvent } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import type { CollectorEntry } from "@zibby/contracts";
import {
  Button,
  Checkbox,
  Container,
  Icon,
  MenuButton,
  TextLink,
  Typography,
} from "@zibby/design-system";
import { linkLabel } from "../downloads";
import { LinkRow } from "./LinkRow";

export enum CollectorRowTestId {
  Entry = "download-collector-entry",
  Availability = "download-collector-availability",
  Link = "download-collector-link",
  Destination = "download-collector-entry-destination",
  Add = "download-collector-entry-add",
}

export interface CollectorRowProps {
  entry: CollectorEntry;
  /** Where the link goes; omitted inside a package when it is the package's own folder. */
  destination?: string;
  picked: boolean;
  disabled: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onPick: (next: boolean) => void;
  /** Adds just this link to downloads now. */
  onAdd: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onChangeDestination: () => void;
  onRemove: () => void;
  onDragStart: () => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
  onDragEnd: () => void;
}

const WEB_LINK = /^https?:\/\//i;

/**
 * One collected link on one line: checkbox, provider favicon, availability, link, destination, added, "+". The link
 * is remote-controlled text: it becomes an anchor only for http(s) and otherwise renders as text.
 */
export function CollectorRow({
  entry,
  destination,
  picked,
  disabled,
  canMoveUp,
  canMoveDown,
  onPick,
  onAdd,
  onMoveUp,
  onMoveDown,
  onChangeDestination,
  onRemove,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: CollectorRowProps) {
  const t = useTranslations("downloads.collector");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const state =
    entry.available === true ? "available" : entry.available === false ? "unavailable" : "unknown";
  const added = new Date(entry.capturedAt);
  const label = linkLabel(entry.url);
  return (
    <div
      aria-description={t("moveHint")}
      data-testid={`${CollectorRowTestId.Entry}-${entry.id}`}
      draggable={!disabled}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", entry.url);
        onDragStart();
      }}
      onDrop={onDrop}
    >
      <LinkRow
        destination={destination}
        destinationTestId={`${CollectorRowTestId.Destination}-${entry.id}`}
        link={
          <Container minW0 data-testid={`${CollectorRowTestId.Link}-${entry.id}`}>
            {WEB_LINK.test(entry.url) ? (
              <TextLink truncate href={entry.url} rel="noreferrer" target="_blank">
                {label}
              </TextLink>
            ) : (
              <Typography truncate size="sm" type="note">
                {label}
              </Typography>
            )}
          </Container>
        }
        providerId={entry.providerId}
        select={
          <Checkbox
            checked={picked}
            disabled={disabled}
            label={label}
            onChange={onPick}
            size="sm"
          />
        }
        status={
          <Icon
            aria-hidden={false}
            aria-label={t(state)}
            data-state={state}
            data-testid={`${CollectorRowTestId.Availability}-${entry.id}`}
            name={state === "available" ? "check" : state === "unavailable" ? "x" : "help"}
            role="img"
            size="sm"
            tone={state === "available" ? "ok" : state === "unavailable" ? "bad" : "faint"}
          />
        }
        trailing={
          <>
            <Typography size="sm" title={added.toLocaleString()} type="note" variant="tertiary">
              {format.relativeTime(added, now)}
            </Typography>
            <Button
              aria-label={t("addOne", { url: label })}
              data-testid={`${CollectorRowTestId.Add}-${entry.id}`}
              disabled={disabled}
              icon="plus"
              intent="ghost"
              onClick={onAdd}
              size="sm"
            />
            <MenuButton
              ariaLabel={t("entryActions", { url: label })}
              disabled={disabled}
              intent="ghost"
              items={[
                {
                  id: "destination",
                  label: t("changeDestination"),
                  icon: "folder",
                  onSelect: onChangeDestination,
                },
                {
                  id: "up",
                  label: t("moveUp"),
                  icon: "arrowUp",
                  disabled: !canMoveUp,
                  onSelect: onMoveUp,
                },
                {
                  id: "down",
                  label: t("moveDown"),
                  icon: "arrowDown",
                  disabled: !canMoveDown,
                  onSelect: onMoveDown,
                },
                { id: "sep", divider: true },
                {
                  id: "remove",
                  label: t("removeOne"),
                  icon: "trash",
                  danger: true,
                  onSelect: onRemove,
                },
              ]}
              size="sm"
            />
          </>
        }
      />
    </div>
  );
}
