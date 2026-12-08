export const TRACKERAX_DEFAULT_BASE_URL = "https://gps.trackerax.com/api";

export type TrackeraxEnv = {
  /** "true" switches TrackeraX on. Anything else, or nothing, keeps it off. */
  TRACKERAX_ENABLED?: string;
  TRACKERAX_BASE_URL?: string;
  /** Account key (user_api_hash). Worker secret: never sent to a browser and never logged. */
  TRACKERAX_API_HASH?: string;
};

export type TrackeraxConfig = { baseUrl: string; apiHash: string };

export const isTrackeraxEnabled = (env: TrackeraxEnv) =>
  String(env.TRACKERAX_ENABLED ?? "").trim().toLowerCase() === "true";

export function readTrackeraxConfig(env: TrackeraxEnv): TrackeraxConfig | null {
  if (!isTrackeraxEnabled(env)) return null;
  const apiHash = String(env.TRACKERAX_API_HASH ?? "").trim();
  const baseUrl = (String(env.TRACKERAX_BASE_URL ?? "").trim() || TRACKERAX_DEFAULT_BASE_URL).replace(/\/+$/, "");
  // The key travels in the query string, so it must never leave over plain HTTP.
  if (!apiHash || !/^https:\/\//i.test(baseUrl)) return null;
  return { baseUrl, apiHash };
}
