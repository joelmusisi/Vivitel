/**
 * Keeps answers in this tab's memory for a short time, and shares a request that is already running.
 * Nothing is stored in the browser or on a server. Failed or incomplete answers are not kept.
 */
export function createBriefCache<T>(maxEntries = 60) {
  const kept = new Map<string, { until: number; value: T }>();
  const running = new Map<string, Promise<{ value: T; keep: boolean }>>();
  return async (key: string, keepMs: number, load: () => Promise<{ value: T; keep: boolean }>): Promise<T> => {
    const hit = kept.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
    kept.delete(key);
    let request = running.get(key);
    if (!request) {
      request = load().finally(() => running.delete(key));
      running.set(key, request);
      const result = await request;
      if (result.keep) {
        kept.set(key, { until: Date.now() + keepMs, value: result.value });
        if (kept.size > maxEntries) kept.delete(kept.keys().next().value as string);
      }
      return result.value;
    }
    return (await request).value;
  };
}

/** A finished period no longer changes; one that is still running is asked again after a minute. */
export const keepMsForPeriod = (endMs: number) => (Number.isFinite(endMs) && endMs < Date.now() - 60 * 60_000 ? 10 * 60_000 : 60_000);
