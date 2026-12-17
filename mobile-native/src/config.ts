/** Production API — same as web frontend. Override for local dev if needed. */
export const API_BASE_URL = "https://api.vivitelematics.ca";

export const APP_NAME = "VIVI Telematics";

/** Served by the web frontend (frontend/public/privacy.html); also the Play Console privacy policy URL. */
export const PRIVACY_POLICY_URL = "https://us.vivitelematics.ca/privacy";

/** Web host whose paths open the app (Android App Links / iOS Universal Links), plus the app's own scheme. */
export const DEEP_LINK_HOST = "us.vivitelematics.ca";
export const DEEP_LINK_SCHEME = "vivimobile";

export const SERVERS = [
  { id: "us", label: "US" },
  { id: "za", label: "ZA" },
  { id: "ent", label: "Enterprise" },
  { id: "ae", label: "UAE" },
  { id: "uk", label: "UK" }
] as const;

export type ServerId = (typeof SERVERS)[number]["id"];
export const DEFAULT_SERVER: ServerId = "us";

export function isServerId(value: string): value is ServerId {
  return SERVERS.some((server) => server.id === value);
}
