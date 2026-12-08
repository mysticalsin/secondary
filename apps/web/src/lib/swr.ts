// Stale-While-Revalidate (SWR) cache + Prefetch-on-Intent helper.
// Powers instant (<16ms) transitions on revisited or hovered brains, tabs, and views while
// silently refreshing fresh data in the background. Errors are never cached.

interface Entry {
  at: number;
  data: unknown;
}

const DEFAULT_TTL_MS = 30_000;
const SESSION_TTL_MS = 60_000;
const SESSION_PREFIX = "sec_swr_v1:";
const PERSIST_PATTERNS = ["brains:nav", "home:", "excom", "brains:showcase", "graph:"];
const store = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();
const listeners = new Set<(prefix?: string) => void>();

function canUseSession(): boolean {
  return typeof sessionStorage !== "undefined" && import.meta.env.MODE !== "test";
}

function shouldPersist(key: string): boolean {
  const bare = key.replace(/^\d+:/, "");
  return PERSIST_PATTERNS.some((p) => bare.startsWith(p));
}

function writeSession(key: string, entry: Entry): void {
  if (!canUseSession() || !shouldPersist(key)) return;
  try {
    const raw = JSON.stringify(entry);
    if (raw.length <= 260_000) sessionStorage.setItem(SESSION_PREFIX + key, raw);
  } catch {
    // storage quota full or private mode
  }
}

function readSession<T>(key: string, maxAgeMs: number): T | null {
  if (!canUseSession() || !shouldPersist(key)) return null;
  try {
    const raw = sessionStorage.getItem(SESSION_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Entry;
    if (!parsed || typeof parsed.at !== "number") return null;
    if (Date.now() - parsed.at > Math.max(maxAgeMs, SESSION_TTL_MS)) return null;
    store.set(key, parsed);
    return parsed.data as T;
  } catch {
    return null;
  }
}

function clearSessionPrefix(prefix?: string): void {
  if (!canUseSession()) return;
  try {
    const match = SESSION_PREFIX + (prefix ?? "");
    const toRemove: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k?.startsWith(match)) toRemove.push(k);
    }
    for (const k of toRemove) sessionStorage.removeItem(k);
  } catch {
    // ignore
  }
}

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
  clearSessionPrefix(prefix);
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
  if (hit) {
    if (Date.now() - hit.at <= maxAgeMs) return hit.data as T;
  }
  return readSession<T>(key, maxAgeMs);
}

export function swrSet<T>(key: string, data: T): void {
  const entry = { at: Date.now(), data };
  store.set(key, entry);
  writeSession(key, entry);
}

export function swrFetch<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const active = inflight.get(key);
  if (active) return active as Promise<T>;
  const p = loader()
    .then((data) => {
      const entry = { at: Date.now(), data };
      store.set(key, entry);
      writeSession(key, entry);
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
  clearSessionPrefix();
  store.clear();
  inflight.clear();
}
