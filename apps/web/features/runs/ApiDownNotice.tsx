"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Alert, Container } from "@zibby/design-system";
import { useApiUnreachable } from "./runEvents";

/** A short blip (a reload of the API in dev, a network hiccup) says nothing. */
const SHOW_AFTER_MS = 3_000;

/** App-wide warning while the API's event stream is down; it goes away on reconnect. */
export function ApiDownNotice() {
  const t = useTranslations("apiDown");
  const down = useApiUnreachable();
  const [late, setLate] = useState(false);

  useEffect(() => {
    if (!down) return;
    const timer = setTimeout(() => setLate(true), SHOW_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [down]);

  if (!down || !late) return null;
  return (
    <Container padding="100">
      <Alert severity="warn" title={t("title")}>
        {t("body")}
      </Alert>
    </Container>
  );
}
