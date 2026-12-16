import type { DownloadItemState } from "@zibby/contracts";
import { DownloadItemStateSchema, DownloadReasonSchema } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import cs from "../../i18n/messages/cs.json";
import en from "../../i18n/messages/en.json";
import {
  activeEntries,
  formatBytes,
  formatDuration,
  historyEntries,
  queuePositions,
} from "./downloads";
import { batch, item } from "./testing/fixtures";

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

  it("leaves proposals out", () => {
    const proposal = batch({ startedAt: null, items: [item({ state: "proposed" })] });
    expect(activeEntries([proposal])).toEqual([]);
  });

  it("formats sizes and durations", () => {
    expect(formatBytes(1536, "en")).toBe("1.5 kB");
    expect(formatBytes(3 * 1024 ** 3, "cs")).toBe("3 GB");
    expect(formatDuration(65)).toBe("1 min 5 s");
    expect(formatDuration(3700)).toBe("1 h 1 min");
  });
});
