/** Production API — same as web frontend. Override for local dev if needed. */
export const API_BASE_URL = "https://api.vivitelematics.ca";

export const APP_NAME = "VIVI Telematics";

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
