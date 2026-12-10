import { type FieldValues, type Path, useController } from "react-hook-form";
import { SelectField, type SelectFieldMultiProps } from "@zibby/design-system";

export interface FormMultiSelectProps<
  T extends string = string,
  TFieldValues extends FieldValues = FieldValues,
> extends Omit<SelectFieldMultiProps<T>, "value" | "onValueChange" | "multi"> {
  name: Path<TFieldValues>;
}

/** RHF-bound pick-many {@link SelectField}; the field value is a `T[]`. */
export function FormMultiSelect<
  T extends string = string,
  TFieldValues extends FieldValues = FieldValues,
>({ name, error, hint, ...props }: FormMultiSelectProps<T, TFieldValues>) {
  const { field, fieldState } = useController<TFieldValues>({ name });
  return (
    <SelectField<T>
      {...props}
      multi
      error={fieldState.error?.message ?? error}
      hint={hint}
      onValueChange={(val) => field.onChange(val)}
      value={(field.value ?? []) as T[]}
    />
  );
}
