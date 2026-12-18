import type { FeedItem } from "./runDetailModel";

/** A collapsed run of hidden material: `items` are the originals, rendered unfiltered when expanded. */
export type HiddenFeedItem = { kind: "hidden"; key: string; count: number; items: FeedItem[] };
export type FocusedFeedItem = FeedItem | HiddenFeedItem;

/**
 * Focus mode for the live feed: agent text and my messages stay; tool calls and whole tool/gate
 * phases (`raw`) fold into one `hidden` entry per consecutive run, placed right after the agent
 * they came from. An agent left with no text disappears unless it is still live (its streaming
 * indicator stays).
 */
export function focusLiveFeed(items: FeedItem[]): FocusedFeedItem[] {
  const out: FocusedFeedItem[] = [];
  let pending: HiddenFeedItem | null = null;
  const hide = (phaseId: string, item: FeedItem, count: number) => {
    pending ??= { kind: "hidden", key: `h-${phaseId}`, count: 0, items: [] };
    pending.count += count;
    pending.items.push(item);
  };
  const flush = () => {
    if (pending) out.push(pending);
    pending = null;
  };

  for (const item of items) {
    if (item.kind !== "agent") {
      if (item.kind === "you") flush();
      out.push(item);
      continue;
    }
    if (item.raw) {
      // a running gate keeps a stub bubble so its live indicator stays
      if (item.live) {
        flush();
        out.push({ ...item, blocks: [] });
      }
      hide(item.phaseId, item, 1);
      continue;
    }
    const text = item.blocks.filter((b) => b.kind === "text");
    const toolBlocks = item.blocks.filter((b) => b.kind === "tools");
    if (text.length || item.live) {
      flush();
      out.push(toolBlocks.length ? { ...item, blocks: text } : item);
      if (toolBlocks.length)
        hide(
          item.phaseId,
          { ...item, blocks: toolBlocks, live: false, rounds: [] },
          toolBlocks.length,
        );
    } else if (toolBlocks.length) {
      // dropped whole: the original keeps its earlier rounds reachable in the expander
      hide(item.phaseId, item, toolBlocks.length);
    }
  }
  flush();
  return out;
}
