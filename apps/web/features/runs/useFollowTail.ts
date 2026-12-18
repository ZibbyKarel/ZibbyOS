import { useCallback, useEffect, useRef, useState } from "react";

const BOTTOM_THRESHOLD_PX = 24;

const pin = (el: HTMLElement) => {
  el.scrollTop = el.scrollHeight;
};

const distanceFromBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight;

/**
 * Keeps a scroll container pinned to its tail while the user is at the bottom. A user who scrolled
 * up is left alone; `scrollToBottom` jumps down and resumes following.
 */
export function useFollowTail(el: HTMLElement | null, contentKey: unknown, enabled: boolean) {
  const [atBottom, setAtBottom] = useState(true);
  const following = useRef(true);

  const scrollToBottom = useCallback(() => {
    if (!el) return;
    pin(el);
    following.current = true;
    setAtBottom(true);
  }, [el]);

  useEffect(() => {
    if (!el || !enabled) return;
    const onScroll = () => {
      const at = distanceFromBottom(el) <= BOTTOM_THRESHOLD_PX;
      following.current = at;
      setAtBottom(at);
    };
    el.addEventListener("scroll", onScroll);
    return () => el.removeEventListener("scroll", onScroll);
  }, [el, enabled]);

  // Re-enabling (back on the live tab) starts following again, like a first open.
  const [wasEnabled, setWasEnabled] = useState(enabled);
  if (enabled !== wasEnabled) {
    setWasEnabled(enabled);
    if (enabled) setAtBottom(true);
  }
  useEffect(() => {
    if (enabled) following.current = true;
  }, [enabled]);

  useEffect(() => {
    if (el && enabled && following.current) pin(el);
  }, [el, enabled, contentKey]);

  return { atBottom: enabled ? atBottom : true, scrollToBottom };
}
