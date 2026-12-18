"use client";

import { useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { Button, Stack, TextInputField } from "@zibby/design-system";
import { getDesktopPickDirectory } from "../desktopWeb";

const subscribeNever = () => () => undefined;
const getNull = () => null;

export interface DirectoryPickerFieldProps {
  label: string;
  value: string;
  onChange: (path: string) => void;
  placeholder?: string;
  disabled?: boolean;
  hint?: string;
  error?: string;
  hideLabel?: boolean;
  "data-testid"?: string;
}

/**
 * A folder path field. In the desktop app (local mode) the path is read-only and set through the
 * native folder dialog; in a browser or remote mode there is no dialog, so it stays a text input.
 */
export function DirectoryPickerField({
  label,
  value,
  onChange,
  placeholder,
  disabled,
  hint,
  error,
  hideLabel,
  "data-testid": testId,
}: DirectoryPickerFieldProps) {
  const t = useTranslations("directoryPicker");
  // null on the server and during hydration, so both renders agree; the bridge never changes.
  const pick = useSyncExternalStore(subscribeNever, getDesktopPickDirectory, getNull);

  const field = (
    <TextInputField
      data-testid={testId}
      disabled={disabled}
      error={error}
      hideLabel={hideLabel}
      hint={hint}
      label={label}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      readOnly={pick !== null}
      value={value}
    />
  );
  if (!pick) return field;

  const choose = async () => {
    const chosen = await pick(value || undefined);
    if (chosen) onChange(chosen);
  };
  return (
    <Stack align="end" direction="row" gap="100">
      {field}
      <Button
        data-testid={testId ? `${testId}-pick` : undefined}
        disabled={disabled}
        icon="folder"
        onClick={() => void choose()}
        size="sm"
      >
        {t("choose")}
      </Button>
    </Stack>
  );
}
