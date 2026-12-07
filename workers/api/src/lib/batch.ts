// Bounded-concurrency async helpers so Cloudflare Workers never fire 100+ simultaneous
// unbatched Durable Object RPCs or allow one slow/failing workspace to 500 a whole dashboard.

/** Run `fn` over `items` with at most `concurrency` promises in flight, preserving order. */
export async function mapBatched<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!items.length) return [];
  const cap = Math.max(1, Math.min(concurrency, items.length));
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: cap }, async () => {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await fn(items[idx] as T, idx);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Like `mapBatched`, but isolates individual item failures (returning `null` for any rejected
 * item while logging a concise structured warning) so one workspace glitch never crashes a view.
 */
export async function mapBatchedSettled<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
  tag?: string,
): Promise<(R | null)[]> {
  return mapBatched(items, concurrency, async (item, index) => {
    try {
      return await fn(item, index);
    } catch (err) {
      if (tag) {
        console.warn(
          JSON.stringify({
            at: tag,
            index,
            error: err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160),
          }),
        );
      }
      return null;
    }
  });
}
