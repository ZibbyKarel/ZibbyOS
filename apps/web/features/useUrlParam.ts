"use client";

import type { Route } from "next";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useDebouncedValue } from "../hooks/useDebouncedValue";

const SEARCH_DEBOUNCE_MS = 300;

/** The URL keeps `params` with `key` set to `value` (or removed when it is the default). */
function replaceParam(
  router: ReturnType<typeof useRouter>,
  pathname: string,
  params: URLSearchParams,
  key: string,
  value: string,
  defaultValue: string,
) {
  const next = new URLSearchParams(params);
  if (value === defaultValue) next.delete(key);
  else next.set(key, value);
  const qs = next.toString();
  router.replace((qs ? `${pathname}?${qs}` : pathname) as Route, { scroll: false });
}

/** todo-20: a page filter that lives in `?key=` so returning to the page restores it.
 *  The default value is never written; other query params are preserved. */
export function useUrlParam(key: string, defaultValue: string): [string, (v: string) => void] {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const value = params.get(key) ?? defaultValue;
  return [value, (v) => replaceParam(router, pathname, params, key, v, defaultValue)];
}

/** A free-text search box bound to `?q=`: types locally, writes the URL debounced (300 ms,
 *  `replace` — no history entry per keystroke). An outside URL change re-seeds the box. */
export function useUrlSearch(key = "q"): [string, (v: string) => void] {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const fromUrl = params.get(key) ?? "";
  const [text, setText] = useState(fromUrl);
  const debounced = useDebouncedValue(text, SEARCH_DEBOUNCE_MS);
  const lastWritten = useRef(fromUrl);
  // Back/forward or a pinned link changed the URL: follow it.
  useEffect(() => {
    if (fromUrl !== lastWritten.current) {
      lastWritten.current = fromUrl;
      setText(fromUrl);
    }
  }, [fromUrl]);
  // Write only when the debounced text itself changed, so a stale debounce never overwrites an outside change.
  useEffect(() => {
    if (debounced === lastWritten.current) return;
    lastWritten.current = debounced;
    replaceParam(router, pathname, params, key, debounced, "");
  }, [debounced, key, params, pathname, router]);
  return [text, setText];
}

/** Drops several filter keys in ONE replace (separate setters in a row would clobber each other). */
export function useClearUrlParams(): (keys: string[]) => void {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (keys) => {
    const next = new URLSearchParams(params);
    for (const key of keys) next.delete(key);
    const qs = next.toString();
    router.replace((qs ? `${pathname}?${qs}` : pathname) as Route, { scroll: false });
  };
}
