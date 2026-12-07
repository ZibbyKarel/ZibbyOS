"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { LogoUpload, type LogoUploadProps } from "@zibby/design-system";
import { toastBus } from "../Toaster/toastBus";
import { readLogoFile } from "./EntityLogoField";

export interface EditableEntityLogoProps {
  /** The page's own mark (EntityLogo / IconTile), wrapped with the "Edit" overlay. */
  children: ReactNode;
  src?: string;
  radius: LogoUploadProps["radius"];
  /** A picked logo as a data URI, or `null` when removed. */
  onChange: (logo: string | null) => void;
}

/** In-place logo editing on a detail-page header: click the mark to pick a file. */
export function EditableEntityLogo({ children, src, radius, onChange }: EditableEntityLogoProps) {
  const t = useTranslations();
  return (
    <LogoUpload
      changeAriaLabel={t("logo.edit")}
      changeLabel={t("entity.company.edit")}
      onRemove={() => onChange(null)}
      onSelect={(file) =>
        readLogoFile(file, onChange, () => toastBus.emit({ message: t("logo.invalid") }))
      }
      radius={radius}
      removeLabel={t("logo.remove")}
      src={src}
    >
      {children}
    </LogoUpload>
  );
}
