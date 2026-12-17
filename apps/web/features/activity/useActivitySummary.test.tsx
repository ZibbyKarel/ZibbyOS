import { renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import en from "../../i18n/messages/en.json";
import cs from "../../i18n/messages/cs.json";
import { useActivitySummary } from "./useActivitySummary";

const entry = {
  summary: "started downloading 2 file(s)",
  summaryKey: "downloads.started",
  summaryParams: { count: 2 },
};
const summaryOf = (locale: "cs" | "en", messages: typeof en) =>
  renderHook(() => useActivitySummary(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <NextIntlClientProvider locale={locale} messages={messages}>
        {children}
      </NextIntlClientProvider>
    ),
  }).result.current;

describe("useActivitySummary", () => {
  it("translates a known code into the operator's language", () => {
    expect(summaryOf("cs", cs as typeof en)(entry)).toBe("Spuštěno stahování 2 souborů");
    expect(summaryOf("en", en)(entry)).toBe("Started downloading 2 files");
    expect(summaryOf("en", en)({ ...entry, summaryParams: { count: 1 } })).toBe(
      "Started downloading 1 file",
    );
    expect(
      summaryOf(
        "cs",
        cs as typeof en,
      )({
        summary: "x",
        summaryKey: "downloads.startFailed",
        summaryParams: { message: "boom" },
      }),
    ).toBe("Schválené stahování se nepodařilo spustit: boom");
  });

  it("falls back to the English summary without a code, with an unknown one, or with bad params", () => {
    const translate = summaryOf("cs", cs as typeof en);
    expect(translate({ summary: "plain" })).toBe("plain");
    expect(translate({ summary: "english", summaryKey: "downloads.nothing" })).toBe("english");
    expect(translate({ summary: "english", summaryKey: "toString" })).toBe("english");
    expect(translate({ summary: "english", summaryKey: "downloads" })).toBe("english");
    expect(translate({ ...entry, summaryParams: {} })).toBe(entry.summary);
  });
});
