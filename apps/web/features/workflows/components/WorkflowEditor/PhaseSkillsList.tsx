"use client";
import { Button, Container, SelectField, Stack, Typography } from "@zibby/design-system";
import { useWdT } from "./useWdT";

/** The contract cap on a phase's skills. */
export const MAX_PHASE_SKILLS = 8;

export enum PhaseSkillsListTestId {
  Root = "wd-phase-skills",
  Row = "wd-phase-skill",
  Up = "wd-phase-skill-up",
  Down = "wd-phase-skill-down",
  Remove = "wd-phase-skill-remove",
  Add = "wd-phase-skill-add",
}

export interface PhaseSkillsListProps {
  /** The phase's skill ids, in injection order. */
  value: readonly string[];
  /** Every skill the operator can pick (id + display name). */
  options: readonly { id: string; name: string }[];
  onChange: (next: string[]) => void;
}

/**
 * A phase's ordered skill list: add from the catalog, remove, move up/down. Order is
 * injection order, so it is shown numbered. Domain composite — the DS has no ordered
 * multi-select primitive; built from DS `Button` / `SelectField` / `Typography`.
 */
export function PhaseSkillsList({ value, options, onChange }: PhaseSkillsListProps) {
  const t = useWdT("workflowDetail.inspector");
  const nameOf = (id: string) => options.find((o) => o.id === id)?.name ?? id;
  const move = (i: number, by: -1 | 1) => {
    const next = [...value];
    const [item] = next.splice(i, 1);
    if (item === undefined) return;
    next.splice(i + by, 0, item);
    onChange(next);
  };
  const free = options.filter((o) => !value.includes(o.id));
  return (
    <Stack data-testid={PhaseSkillsListTestId.Root} gap="50">
      <Typography size="xs" type="note" variant="tertiary">
        {t("skillsHint")}
      </Typography>
      {value.map((id, i) => (
        <Stack align="center" direction="row" gap="50" key={id}>
          <Container grow data-testid={`${PhaseSkillsListTestId.Row}-${id}`}>
            <Typography mono truncate size="xs" type="note" weight="bold">
              {`${i + 1}. ${nameOf(id)}`}
            </Typography>
          </Container>
          <Button
            aria-label={t("skillUp")}
            data-testid={`${PhaseSkillsListTestId.Up}-${id}`}
            disabled={i === 0}
            intent="ghost"
            onClick={() => move(i, -1)}
            size="sm"
          >
            ↑
          </Button>
          <Button
            aria-label={t("skillDown")}
            data-testid={`${PhaseSkillsListTestId.Down}-${id}`}
            disabled={i === value.length - 1}
            intent="ghost"
            onClick={() => move(i, 1)}
            size="sm"
          >
            ↓
          </Button>
          <Button
            aria-label={t("skillRemove")}
            data-testid={`${PhaseSkillsListTestId.Remove}-${id}`}
            intent="ghost"
            onClick={() => onChange(value.filter((s) => s !== id))}
            size="sm"
          >
            ✕
          </Button>
        </Stack>
      ))}
      {value.length < MAX_PHASE_SKILLS && free.length > 0 && (
        <Container data-testid={PhaseSkillsListTestId.Add}>
          <SelectField
            label={t("skillAdd")}
            onValueChange={(id) => id && onChange([...value, id])}
            options={[
              { value: "", label: t("skillPick") },
              ...free.map((o) => ({ value: o.id, label: o.name })),
            ]}
            size="xs"
            value=""
          />
        </Container>
      )}
    </Stack>
  );
}
