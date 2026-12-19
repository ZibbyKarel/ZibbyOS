import { describe, expect, it } from "vitest";
import { isSameTask, jaccard, slackThreadKey, todoTokens } from "./todo-dedupe";

describe("todo-dedupe", () => {
  it("normalizes diacritics, case and the (do date) suffix", () => {
    expect(
      jaccard(todoTokens("Opravit přihlášení (do 2026-12-31)"), todoTokens("opravit prihlaseni")),
    ).toBe(1);
  });

  it("derives the same thread key from a permalink and a reply permalink", () => {
    const root = slackThreadKey("https://t.slack.com/archives/C9/p1797236739331219");
    expect(root).toBe("C9:1797236739.331219");
    expect(
      slackThreadKey(
        "https://t.slack.com/archives/C9/p1797299999000000?thread_ts=1797236739.331219&cid=C9",
      ),
    ).toBe(root);
    expect(slackThreadKey("https://example.com/x")).toBeUndefined();
  });

  it("isSameTask", () => {
    expect(
      isSameTask(
        { text: "opravit login", urls: ["https://a.slack.com/archives/C1/p1000000000000001"] },
        { text: "opravit login", urls: ["https://a.slack.com/archives/C2/p1000000000000002"] },
      ),
    ).toBe(true);
    const same = ["https://t.slack.com/archives/C9/p1797236739331219"];
    expect(
      isSameTask(
        { text: "code review PR 12", urls: same },
        { text: "rebase PR 99 na main", urls: same },
      ),
    ).toBe(false);
    expect(
      isSameTask(
        { text: "nasadit novou verzi aplikace", urls: same },
        { text: "nasadit novou verzi", urls: same },
      ),
    ).toBe(true);
    expect(
      isSameTask(
        { text: "napsat report", urls: ["https://t.slack.com/archives/C1/p1797236739331219"] },
        { text: "koupit kavu", urls: ["https://t.slack.com/archives/C2/p1797236739331220"] },
      ),
    ).toBe(false);
  });
});

describe("todo-dedupe hardening", () => {
  const same = ["https://t.slack.com/archives/C9/p1797236739331219"];
  it("strips every (do date) occurrence", () => {
    expect(todoTokens("x (do 2026-12-20) (do 2026-12-21)")).toEqual(todoTokens("x"));
  });
  it("number veto", () => {
    expect(
      isSameTask({ text: "code review PR 12", urls: [] }, { text: "code review PR 13", urls: [] }),
    ).toBe(false);
    expect(
      isSameTask({ text: "review PR 12", urls: same }, { text: "review PR 13", urls: same }),
    ).toBe(false);
    expect(
      isSameTask(
        { text: "opravit CZ3TDR1-852", urls: [] },
        { text: "opravit CZ3TDR1-856", urls: [] },
      ),
    ).toBe(false);
    expect(
      isSameTask(
        { text: "code review PR 12", urls: [] },
        { text: "code review PR 12 dnes", urls: [] },
      ),
    ).toBe(true);
  });
  it("thread key ignores query order", () => {
    expect(
      slackThreadKey("https://t.slack.com/archives/C9/p1?cid=C9&thread_ts=1797236739.331219"),
    ).toBe("C9:1797236739.331219");
  });
});
