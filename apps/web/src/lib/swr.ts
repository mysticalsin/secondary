// Stale-While-Revalidate (SWR) cache + Prefetch-on-Intent helper.
// Powers instant (<16ms) transitions on revisited or hovered brains, tabs, and views while
// silently refreshing fresh data in the background. Errors are never cached.

interface Entry {
  at: number;
  data: unknown;
}

const DEFAULT_TTL_MS = 30_000;
const store = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();
const listeners = new Set<(prefix?: string) => void>();

let channel: BroadcastChannel | null = null;
try {
  if (typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel("secondary:sync");
    channel.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as { type?: string; prefix?: string } | null;
      if (msg?.type === "invalidate") {
        dropLocal(msg.prefix);
        for (const fn of listeners) fn(msg.prefix);
      }
    };
  }
} catch {
  channel = null;
}

function dropLocal(prefix?: string): void {
  if (!prefix) {
    store.clear();
    return;
  }
  for (const k of store.keys()) {
    if (k.startsWith(prefix)) store.delete(k);
  }
}

export function swrSubscribe(fn: (prefix?: string) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function swrPeek<T>(key: string, maxAgeMs = DEFAULT_TTL_MS): T | null {
  const hit = store.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > maxAgeMs) return null;
  return hit.data as T;
}

export function swrSet<T>(key: string, data: T): void {
  store.set(key, { at: Date.now(), data });
}

export function swrFetch<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const active = inflight.get(key);
  if (active) return active as Promise<T>;
  const p = loader()
    .then((data) => {
      store.set(key, { at: Date.now(), data });
      return data;
    })
    .finally(() => {
      if (inflight.get(key) === p) inflight.delete(key);
    });
  inflight.set(key, p);
  return p;
}

/** Prefetch on pointer hover or keyboard focus (Doherty threshold / prefetch on intent). */
export function swrPrefetch<T>(
  key: string,
  loader: () => Promise<T>,
  freshWindowMs = 15_000,
): void {
  if (swrPeek(key, freshWindowMs) !== null || inflight.has(key)) return;
  void swrFetch(key, loader).catch(() => {});
}

export function swrInvalidate(prefix?: string): void {
  dropLocal(prefix);
  for (const fn of listeners) fn(prefix);
  try {
    channel?.postMessage({ type: "invalidate", prefix });
  } catch {
    // channel closed or unavailable
  }
}

export function swrClear(): void {
  store.clear();
  inflight.clear();
}
