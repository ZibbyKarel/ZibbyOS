import { Stack, Typography } from "@zibby/design-system";

/** Agent-written text: plain characters and line breaks, never markdown or HTML. */
export function PlainText({ text }: { text: string }) {
  return (
    <Stack gap="50">
      {text
        .split("\n")
        .filter((line) => line.trim())
        .map((line, index) => (
          <Typography wrapAnywhere key={index} size="sm" type="text">
            {line}
          </Typography>
        ))}
    </Stack>
  );
}
