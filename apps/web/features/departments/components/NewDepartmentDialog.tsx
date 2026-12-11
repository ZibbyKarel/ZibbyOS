"use client";

import { useTranslations } from "next-intl";
import { z } from "zod";
import { type CreateDepartmentInput, CreateDepartmentInputSchema } from "@zibby/contracts";
import {
  Button,
  CodeTile,
  Dialog,
  Grid,
  type IconName,
  Panel,
  Stack,
  Tag,
  Typography,
  iconNames,
} from "@zibby/design-system";
import {
  FormSegmentPicker,
  FormSelect,
  FormTextArea,
  FormTextInput,
  useFormControls,
  useWatch,
  zodResolver,
} from "@zibby/forms";

export enum NewDepartmentDialogTestId {
  Id = "new-department-id",
  Code = "new-department-code",
  Name = "new-department-name",
  Tagline = "new-department-tagline",
  Mandate = "new-department-mandate",
  Preview = "new-department-preview",
  Submit = "new-department-submit",
  Cancel = "new-department-cancel",
}

/** The contract still requires a colour; it is no longer asked for or shown (colour is
 *  state only), so every new department silently gets this default. */
const DEFAULT_COLOR = "#5b8def";

/** The form edits `tierDefault` as a string ("none" = null); mapped on submit. */
const TIERS = ["none", "ask", "deny", "allow", "notify"] as const;
const FormSchema = CreateDepartmentInputSchema.extend({ tierDefault: z.enum(TIERS) });
type FormValues = z.infer<typeof FormSchema>;

export interface NewDepartmentDialogProps {
  onClose: () => void;
  /** Persist the parsed department; the caller owns the mutation. */
  onCreate: (input: CreateDepartmentInput) => void;
  pending?: boolean;
}

/**
 * The CREATE-ONLY department dialog (D-022) — departments are data now, so the
 * operator can add one. Fields mirror the contract; `tierDefault` "none" maps to
 * `null`.
 */
export function NewDepartmentDialog({ onClose, onCreate, pending }: NewDepartmentDialogProps) {
  const t = useTranslations("departments.create");
  const tc = useTranslations("common");
  const { renderForm, submit } = useFormControls<FormValues>({
    defaultValues: {
      id: "",
      code: "",
      name: "",
      tagline: "",
      mandate: "",
      color: DEFAULT_COLOR,
      icon: "grid",
      fallback: "primary",
      tierDefault: "none",
    },
    resolver: zodResolver(FormSchema),
    mode: "onChange",
    onSubmit: ({ tierDefault, ...values }) => {
      if (pending) return;
      onCreate({ ...values, tierDefault: tierDefault === "none" ? null : tierDefault });
    },
  });

  return renderForm(
    <Dialog
      open
      actions={
        <>
          <Button data-testid={NewDepartmentDialogTestId.Cancel} intent="ghost" onClick={onClose}>
            {tc("cancel")}
          </Button>
          <Button
            data-testid={NewDepartmentDialogTestId.Submit}
            icon="plus"
            intent="primary"
            loading={pending}
            onClick={() => void submit()}
          >
            {t("submit")}
          </Button>
        </>
      }
      ariaLabel={t("title")}
      closeLabel={tc("close")}
      description={t("subtitle")}
      onClose={onClose}
      title={t("title")}
      width="2xl"
    >
      <Grid gap="300" sidebar="right">
        <Stack gap="150">
          <Stack direction="row" gap="150">
            <FormTextInput<FormValues>
              data-testid={NewDepartmentDialogTestId.Code}
              label={t("codeLabel")}
              name="code"
            />
            <FormTextInput<FormValues>
              data-testid={NewDepartmentDialogTestId.Name}
              label={t("nameLabel")}
              name="name"
            />
          </Stack>
          <FormTextInput<FormValues>
            data-testid={NewDepartmentDialogTestId.Id}
            hint={t("idHint")}
            label={t("idLabel")}
            name="id"
          />
          <FormTextInput<FormValues>
            data-testid={NewDepartmentDialogTestId.Tagline}
            label={t("taglineLabel")}
            name="tagline"
          />
          <FormTextArea<FormValues>
            data-testid={NewDepartmentDialogTestId.Mandate}
            label={t("mandateLabel")}
            name="mandate"
          />
          <FormSelect<string, FormValues>
            label={t("iconLabel")}
            name="icon"
            options={(iconNames as readonly IconName[]).map((n) => ({ value: n, label: n }))}
          />
          <FormSegmentPicker<FormValues>
            label={t("fallbackLabel")}
            name="fallback"
            options={[
              { value: "primary", label: t("fallbackPrimary") },
              { value: "orchestrator", label: t("fallbackOrchestrator") },
            ]}
          />
          <FormSegmentPicker<FormValues>
            label={t("tierLabel")}
            name="tierDefault"
            options={TIERS.map((v) => ({ value: v, label: t(`tier.${v}`) }))}
          />
        </Stack>
        <DepartmentPreview />
      </Grid>
    </Dialog>,
  );
}

/** Live preview: the neutral code plate, name, id and slogan as the operator types. */
function DepartmentPreview() {
  const t = useTranslations("departments.create");
  const [code, name, id, tagline, fallback, tierDefault] = useWatch<
    FormValues,
    ["code", "name", "id", "tagline", "fallback", "tierDefault"]
  >({ name: ["code", "name", "id", "tagline", "fallback", "tierDefault"] });
  return (
    <div data-testid={NewDepartmentDialogTestId.Preview}>
      <Panel padding="200">
        <Stack gap="150">
          <CodeTile code={code || "—"} />
          <Stack gap="25">
            <Typography type="title">{name || t("nameLabel")}</Typography>
            <Typography mono type="label" variant="tertiary">
              {id || "—"}
            </Typography>
          </Stack>
          {tagline && (
            <Typography type="note" variant="secondary">
              {tagline}
            </Typography>
          )}
          <Stack wrap direction="row" gap="75">
            <Tag>
              {fallback === "orchestrator" ? t("fallbackOrchestrator") : t("fallbackPrimary")}
            </Tag>
            <Tag>{t(`tier.${tierDefault}`)}</Tag>
          </Stack>
        </Stack>
      </Panel>
    </div>
  );
}
