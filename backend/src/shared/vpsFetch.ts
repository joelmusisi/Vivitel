/** Calls to the VPS never wait forever: a stalled server must give an error the page can retry, not a stuck page. */

export const VPS_READ_TIMEOUT_MS = 10_000;
export const VPS_WRITE_TIMEOUT_MS = 25_000;

const isRetryableStatus = (status: number) => status === 502 || status === 503 || status === 504;

/**
 * Fetch with a limit on the wait for an answer. The limit ends when the answer starts, so long downloads
 * and live streams are not cut. `retryRead` asks once more and is only for calls that change nothing:
 * a write that timed out may still have been saved.
 */
export async function vpsFetch(
  url: string | URL,
  init: RequestInit = {},
  options: { timeoutMs?: number; retryRead?: boolean } = {}
): Promise<Response> {
  const method = String(init.method ?? "GET").toUpperCase();
  const isRead = method === "GET" || method === "HEAD";
  const timeoutMs = options.timeoutMs ?? (isRead ? VPS_READ_TIMEOUT_MS : VPS_WRITE_TIMEOUT_MS);
  const attempts = isRead && options.retryRead ? 2 : 1;
  for (let attempt = 1; ; attempt += 1) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      if (attempt < attempts && isRetryableStatus(response.status)) {
        await response.body?.cancel().catch(() => undefined);
        continue;
      }
      return response;
    } catch (error) {
      if (attempt < attempts) continue;
      throw timedOut ? new Error(`The VPS did not answer within ${timeoutMs / 1000} seconds.`) : error;
    } finally {
      clearTimeout(timer);
    }
  }
}
