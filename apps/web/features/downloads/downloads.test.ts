import type { DownloadItemState } from "@zibby/contracts";
import { DownloadItemStateSchema, DownloadReasonSchema } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import cs from "../../i18n/messages/cs.json";
import en from "../../i18n/messages/en.json";
import {
  activeEntries,
  canResume,
  formatBytes,
  formatDuration,
  historyEntries,
  linkLabel,
  overallProgress,
  queuePositions,
  sizeLabel,
  stopLosesProgress,
} from "./downloads";
import { PROVIDERS, batch, item } from "./testing/fixtures";

describe("download texts", () => {
  it.each([
    ["cs", cs],
    ["en", en],
  ])("%s translates every state and reason code", (_, messages) => {
    for (const state of DownloadItemStateSchema.options)
      expect(messages.downloads.state[state]).toBeTruthy();
    for (const reason of [...DownloadReasonSchema.options, "operator" as const])
      expect(messages.downloads.reason[reason]).toBeTruthy();
  });
});

describe("linkLabel", () => {
  const hash = "0123456789abcdef0123456789abcdef01234567";

  it.each([
    ["a magnet's name", `magnet:?xt=urn:btih:${hash}&dn=Big+Film`, "Big Film"],
    ["a nameless magnet's short hash", `magnet:?xt=urn:btih:${hash}`, "torrent-01234567"],
    [
      "a name without control and direction characters",
      `magnet:?xt=urn:btih:${hash}&dn=Film%E2%80%AE4pm.exe%E2%81%A6%07%0A`,
      "Film4pm.exe",
    ],
    [
      "the hash when nothing visible is left of the name",
      `magnet:?xt=urn:btih:${hash}&dn=%E2%80%AE%E2%80%8B`,
      "torrent-01234567",
    ],
    ["any other link unchanged", "https://webshare.cz/file/a", "https://webshare.cz/file/a"],
  ])("shows %s", (_, url, label) => {
    expect(linkLabel(url)).toBe(label);
  });
});

describe("overallProgress", () => {
  const e = (patch: Parameters<typeof item>[0]) => ({ batch: batch(), item: item(patch) });

  it("is empty without entries", () => {
    expect(overallProgress([])).toEqual({ ratio: 0, done: 0, total: 0 });
  });

  it("leaves unknown sizes out of the ratio but counts them", () => {
    const r = overallProgress([
      e({ size: 100, receivedBytes: 50 }),
      e({ size: null, receivedBytes: 999 }),
      e({ size: 100, receivedBytes: 100, state: "done" }),
    ]);
    expect(r).toEqual({ ratio: 0.75, done: 1, total: 3 });
  });
});

describe("download lists", () => {
  const queued = (id: string, acceptedAt: string, state: DownloadItemState = "queued") =>
    item({ id, state, acceptedAt });
  const early = "2026-12-01T10:00:00.000Z";
  const late = "2026-12-01T11:00:00.000Z";
  // The API lists the newest batch first.
  const batches = [
    batch({ id: "b2", items: [queued("c", late), queued("d", late, "downloading")] }),
    batch({
      id: "b1",
      items: [
        queued("a", early),
        queued("b", early, "waiting"),
        item({ id: "x", state: "done", finishedAt: early }),
      ],
    }),
  ];

  it("numbers the waiting items in the order they will start", () => {
    expect([...queuePositions(batches)]).toEqual([
      ["b1/a", 1],
      ["b1/b", 2],
      ["b2/c", 3],
    ]);
  });

  it("lists running items first, then the queue, and keeps finished ones apart", () => {
    expect(activeEntries(batches).map((e) => e.item.id)).toEqual(["d", "a", "b", "c"]);
    expect(historyEntries(batches).map((e) => e.item.id)).toEqual(["x"]);
  });

  it("does not number an item that waits for its own timer", () => {
    const resting = item({
      id: "rest",
      state: "waiting",
      wait: { until: late, reason: "temporarily-unavailable" },
      acceptedAt: early,
    });
    const list = [batch({ items: [resting, queued("next", late)] })];
    expect([...queuePositions(list)]).toEqual([["b1/next", 1]]);
    expect(activeEntries(list).map((e) => e.item.id)).toEqual(["next", "rest"]);
  });

  it("leaves proposals out", () => {
    const proposal = batch({ startedAt: null, items: [item({ state: "proposed" })] });
    expect(activeEntries([proposal])).toEqual([]);
  });

  it("formats sizes and durations", () => {
    expect(formatBytes(1500, "en")).toBe("1.5 kB");
    expect(formatBytes(3_000_000_000, "cs")).toBe("3 GB");
    expect(formatDuration(65)).toBe("1 min 5 s");
    expect(formatDuration(3700)).toBe("1 h 1 min");
  });
});

describe("global stop", () => {
  it("a stop loses progress only for a running file its provider cannot resume", () => {
    const running = (providerId: string) =>
      batch({ items: [item({ state: "downloading", receivedBytes: 10, providerId })] });
    expect(stopLosesProgress([running("webshare")], PROVIDERS)).toBe(true);
    expect(stopLosesProgress([running("fastshare")], PROVIDERS)).toBe(false);
    expect(stopLosesProgress([batch({ items: [item({ state: "queued" })] })], PROVIDERS)).toBe(
      false,
    );
  });

  it("items held by a global stop keep their queue position", () => {
    const held = item({ state: "waiting", wait: { until: null, reason: "downloads-stopped" } });
    expect(queuePositions([batch({ items: [held] })]).size).toBe(1);
  });
});

describe("sizeLabel", () => {
  const t = (k: string, v?: { size: string }) => (v ? `${k}:${v.size}` : k);
  it("marks a rounded size as approximate", () => {
    expect(sizeLabel(item({ size: null, approxSize: 120_000_000 }), "cs", t)).toBe(
      "approxSize:120 MB",
    );
  });
  it("prefers the real size once it is known", () => {
    expect(sizeLabel(item({ size: 5_000_000, approxSize: 120_000_000 }), "cs", t)).toBe("5 MB");
  });
  it("falls back to pending while running and unknown once finished", () => {
    expect(sizeLabel(item({ size: null, state: "queued" }), "cs", t)).toBe("sizePending");
    expect(sizeLabel(item({ size: null, state: "done" }), "cs", t)).toBe("unknownSize");
  });
});

describe("canResume", () => {
  const held = (reason: "downloads-stopped" | "network") =>
    item({ state: "waiting", wait: { until: null, reason } });
  it("offers resume for a paused item and one held by the global stop", () => {
    expect(canResume(item({ state: "paused" }))).toBe(true);
    expect(canResume(held("downloads-stopped"))).toBe(true);
    expect(canResume(held("network"))).toBe(false);
    expect(canResume(item({ state: "queued" }))).toBe(false);
  });
});
