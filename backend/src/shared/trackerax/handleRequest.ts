import { TrackeraxError, type TrackeraxFetch } from "./client";
import { listTrackeraxDevices, listTrackeraxLive } from "./devices";
import { readTrackeraxConfig, type TrackeraxEnv } from "./secrets";

export type TrackeraxRequest = {
  method: string;
  pathname: string;
  query: Record<string, string>;
  env: TrackeraxEnv;
  fetchImpl?: TrackeraxFetch;
};

export type TrackeraxResult = { status: number; body: Record<string, unknown> };

const wholeNumber = (raw: string | undefined, fallback: number, max: number) => {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback;
};

/** Read-only TrackeraX routes. The caller checks the switch and the signed-in user first. */
export async function handleTrackeraxRequest(input: TrackeraxRequest): Promise<TrackeraxResult> {
  if (input.method.toUpperCase() !== "GET") return { status: 405, body: { error: "The Streamax server is read-only here." } };
  const config = readTrackeraxConfig(input.env);
  if (input.pathname === "/api/streamax/status") {
    return { status: 200, body: { configured: Boolean(config), readOnly: true } };
  }
  if (!config) return { status: 503, body: { error: "The Streamax server is not set up." } };

  const options = { fetchImpl: input.fetchImpl };
  try {
    if (input.pathname === "/api/streamax/devices") {
      const page = wholeNumber(input.query.page, 1, 100_000);
      const limit = wholeNumber(input.query.limit, 100, 500);
      return { status: 200, body: await listTrackeraxDevices(config, { page, limit }, options) };
    }
    if (input.pathname === "/api/streamax/live") {
      const since = wholeNumber(input.query.since, 0, Number.MAX_SAFE_INTEGER) || null;
      return { status: 200, body: await listTrackeraxLive(config, since, options) };
    }
  } catch (error) {
    if (error instanceof TrackeraxError) return { status: error.status, body: { error: error.message } };
    return { status: 502, body: { error: "The Streamax request failed." } };
  }
  return { status: 404, body: { error: "Not found" } };
}
