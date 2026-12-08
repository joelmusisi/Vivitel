import type { TrackeraxConfig } from "./secrets";

/**
 * The only TrackeraX calls Vivi makes. TrackeraX also deletes and changes things over GET
 * (for example /destroy_device), so "GET only" is not enough: every path must be listed here.
 */
export const TRACKERAX_READ_PATHS = ["/get_devices_light", "/get_devices_latest"] as const;
export type TrackeraxReadPath = (typeof TRACKERAX_READ_PATHS)[number];

export const TRACKERAX_TIMEOUT_MS = 8_000;

/**
 * Messages reach the browser, so they never contain the request address (it carries the key) and
 * never name the platform behind Vivi: users only know the device brand, Streamax.
 */
export class TrackeraxError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = "TrackeraxError";
  }
}

export type TrackeraxFetch = (url: string, init: RequestInit) => Promise<Response>;

export type TrackeraxCallOptions = { fetchImpl?: TrackeraxFetch; timeoutMs?: number };

export async function trackeraxGet(
  config: TrackeraxConfig,
  path: TrackeraxReadPath,
  query: Record<string, string | number> = {},
  options: TrackeraxCallOptions = {}
): Promise<Record<string, unknown>> {
  if (!TRACKERAX_READ_PATHS.includes(path)) throw new TrackeraxError("This call is not allowed.", 403);
  const url = new URL(`${config.baseUrl}${path}`);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
  url.searchParams.set("lang", "en");
  url.searchParams.set("user_api_hash", config.apiHash);

  const fetchImpl: TrackeraxFetch = options.fetchImpl ?? ((target, init) => fetch(target, init));
  const controller = new AbortController();
  // Covers the body too: a server that answers and then stalls must not hold the request open.
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? TRACKERAX_TIMEOUT_MS);
  let status = 0;
  let text = "";
  try {
    // Never follow a redirect: it would carry the key to another address.
    const response = await fetchImpl(url.toString(), {
      method: "GET",
      headers: { accept: "application/json" },
      redirect: "manual",
      signal: controller.signal
    });
    status = response.status;
    text = await response.text();
  } catch {
    throw controller.signal.aborted
      ? new TrackeraxError("The Streamax server did not answer in time.", 504)
      : new TrackeraxError("The Streamax server could not be reached.", 502);
  } finally {
    clearTimeout(timer);
  }

  // 502, not 401: the browser reads 401 as "your Vivi session ended".
  // TrackeraX also answers 401 when its API is switched off and 403 when the caller's address is blocked.
  if (status === 401 || status === 403) {
    throw new TrackeraxError("The Streamax server refused access. Check the account key, and that its API is on and Vivi is not blocked.", 502);
  }
  if (status === 429) throw new TrackeraxError("The Streamax server is limiting requests. Try again shortly.", 503);
  if (status < 200 || status >= 300) throw new TrackeraxError(`The Streamax server answered with an error (${status}).`, 502);

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new TrackeraxError("The Streamax server sent an answer Vivi could not read.", 502);
  }
  if ((body as Record<string, unknown>).status === 0) throw new TrackeraxError("The Streamax server rejected the request.", 502);
  return body as Record<string, unknown>;
}
