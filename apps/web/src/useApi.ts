import { type DependencyList, useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "./api";
import { swrFetch, swrInvalidate, swrPeek, swrSubscribe } from "./lib/swr";
import { useApp } from "./state";

export interface Async<T> {
  data: T | null;
  error: string | null;
  status: number | null;
  loading: boolean;
  reload: () => void;
}

export interface UseApiOptions {
  /** Enable stale-while-revalidate caching under this key (0ms instant paint + background refresh). */
  swrKey?: string;
  ttlMs?: number;
}

/** Fetch as the current viewer. Refetches on session refresh, cross-tab invalidation, and dep changes. */
export function useApi<T>(
  fn: () => Promise<T>,
  deps: DependencyList,
  opts?: UseApiOptions,
): Async<T> {
  const { epoch } = useApp();
  const swrKey = opts?.swrKey ? `${epoch}:${opts.swrKey}` : undefined;
  const ttlMs = opts?.ttlMs ?? 30_000;

  const [data, setData] = useState<T | null>(() => (swrKey ? swrPeek<T>(swrKey, ttlMs) : null));
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(() =>
    swrKey ? swrPeek<T>(swrKey, ttlMs) === null : true,
  );
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  // Cross-tab live sync: when another tab invalidates this SWR key, revalidate silently.
  useEffect(() => {
    if (!swrKey) return;
    return swrSubscribe((prefix) => {
      if (!prefix || swrKey.startsWith(prefix)) {
        setTick((t) => t + 1);
      }
    });
  }, [swrKey]);

  useEffect(() => {
    let live = true;
    const cached = swrKey && tick === 0 ? swrPeek<T>(swrKey, ttlMs) : null;
    if (cached !== null) {
      setData(cached);
      setError(null);
      setStatus(null);
      setLoading(false);
    } else if (data === null) {
      setLoading(true);
    }

    const req = swrKey ? swrFetch(swrKey, () => fnRef.current()) : fnRef.current();
    req.then(
      (d) => {
        if (!live) return;
        setData(d);
        setError(null);
        setStatus(null);
        setLoading(false);
      },
      (e: unknown) => {
        if (!live) return;
        // Keep stale data visible if a silent background revalidation fails transiently
        if (cached === null && data === null) setData(null);
        setError(
          e instanceof ApiError
            ? e.reason
            : e instanceof Error
              ? e.message
              : "Something went wrong.",
        );
        setStatus(e instanceof ApiError ? e.status : null);
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
  }, [...deps, epoch, tick, swrKey, ttlMs]);

  const reload = useCallback(() => {
    if (swrKey) swrInvalidate(swrKey);
    else setTick((t) => t + 1);
  }, [swrKey]);
  return { data, error, status, loading, reload };
}
