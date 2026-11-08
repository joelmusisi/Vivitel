import { buildScopedKvKey } from "../scopeIsolation";
import { normalizeCmsv6CompanyLink, type Cmsv6CompanyLink } from "./companyTypes";

export const CMSV6_KV_BASE = "platform:cmsv6";

export type Cmsv6AuthMode = "sso" | "password";

export type Cmsv6PlatformConfig = {
  site: string;
  enabled: boolean;
  authMode: Cmsv6AuthMode;
  baseUrl: string;
  account: string;
  password: string;
  jsession?: string;
  language: string;
  mediaHost: string;
  mediaPort: number;
  /** Optional second platform address (same CMSV6 system on another IP/host) used when the main one is down. */
  backupBaseUrl?: string;
  /** Media host to pair with backupBaseUrl; defaults to its hostname. */
  backupMediaHost?: string;
  toMap: number;
  positioningProtocol: string;
  videoProtocol: string;
  updatedAt?: string;
  /**
   * The CMSV6 company this site's standalone cameras sit under (off ZA). Stored by id;
   * only the company-link routes change it, never a settings save from the browser.
   */
  companyLink?: Cmsv6CompanyLink;
  /** Runtime only (never stored): the tenant this config was loaded for. */
  tenantId?: string;
  /** Runtime only (never stored): off ZA, the platform login must never reach a browser. */
  credentialsHidden?: boolean;
};

export const CMSV6_DEFAULT_CONFIG: Cmsv6PlatformConfig = {
  site: "",
  enabled: false,
  authMode: "sso",
  baseUrl: "https://gps.hboiot.com:8088",
  account: "",
  password: "",
  jsession: "",
  language: "en",
  mediaHost: "gps.hboiot.com",
  mediaPort: 6603,
  toMap: 2,
  positioningProtocol: "JT/T808",
  videoProtocol: "JT/T1078"
};

/** Hosted CMSV6 used by every server except ZA, whose Karongo platform is the default above. */
export const CMSV6_FLEETSCONTROL_DEFAULTS = {
  baseUrl: "https://fleetscontrol.com",
  mediaHost: "fleetscontrol.com",
  mediaPort: 6604
} as const;

/** The CMSV6 login held in server secrets for every server except ZA. */
export type Cmsv6ServerLogin = { account?: string; password?: string; baseUrl?: string };

const trimmed = (value: unknown) => String(value ?? "").trim();

export function hasCmsv6ServerLogin(login: Cmsv6ServerLogin | null | undefined): boolean {
  return Boolean(trimmed(login?.account) && trimmed(login?.password));
}

/** A site's own stored password still wins; otherwise the site signs in with the server login. */
export function withCmsv6ServerLogin(config: Cmsv6PlatformConfig, login: Cmsv6ServerLogin | null | undefined): Cmsv6PlatformConfig {
  if (trimmed(config.password) || !hasCmsv6ServerLogin(login)) return config;
  const baseUrl = trimmed(login?.baseUrl).replace(/\/+$/, "");
  return { ...config, enabled: true, account: trimmed(login?.account), password: trimmed(login?.password), ...(baseUrl ? { baseUrl } : {}) };
}

export function cmsv6ConfigKey(tenantId: string, siteName: string) {
  return buildScopedKvKey(CMSV6_KV_BASE, tenantId, siteName);
}

export function cmsv6SsoSessionKey(tenantId: string, siteName: string, userId: string) {
  const userToken = String(userId ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "") || "session";
  return `${cmsv6ConfigKey(tenantId, siteName)}:sso:${userToken}`;
}

export function publicCmsv6Config(config: Cmsv6PlatformConfig | null) {
  if (!config) {
    return { ...CMSV6_DEFAULT_CONFIG, password: "", jsession: "", passwordSet: false, sessionSet: false, authMode: "sso" };
  }
  const { credentialsHidden, ...visible } = config;
  return {
    ...visible,
    account: credentialsHidden ? "" : config.account,
    password: "",
    jsession: "",
    authMode: config.authMode || "sso",
    passwordSet: Boolean(String(config.password ?? "").trim()),
    sessionSet: Boolean(String(config.jsession ?? "").trim())
  };
}

export function normalizeCmsv6Config(input: Record<string, unknown>, previous?: Cmsv6PlatformConfig | null): Cmsv6PlatformConfig {
  const nextPassword = String(input.password ?? "").trim();
  const nextSession = String(input.jsession ?? "").trim();
  const mediaPort = Number(input.mediaPort ?? previous?.mediaPort ?? CMSV6_DEFAULT_CONFIG.mediaPort);
  const toMap = Number(input.toMap ?? previous?.toMap ?? CMSV6_DEFAULT_CONFIG.toMap);
  const baseUrl = String(input.baseUrl ?? previous?.baseUrl ?? CMSV6_DEFAULT_CONFIG.baseUrl).trim().replace(/\/+$/, "");
  let mediaHost = String(input.mediaHost ?? previous?.mediaHost ?? "").trim();
  if (!mediaHost && baseUrl) {
    try {
      mediaHost = new URL(baseUrl).hostname;
    } catch {
      mediaHost = CMSV6_DEFAULT_CONFIG.mediaHost;
    }
  }
  const backupBaseUrl = String(input.backupBaseUrl ?? previous?.backupBaseUrl ?? "").trim().replace(/\/+$/, "");
  let backupMediaHost = String(input.backupMediaHost ?? previous?.backupMediaHost ?? "").trim();
  if (!backupMediaHost && backupBaseUrl) {
    try {
      backupMediaHost = new URL(backupBaseUrl).hostname;
    } catch {
      backupMediaHost = "";
    }
  }
  const enabledRaw = input.enabled ?? previous?.enabled ?? false;
  const enabled = enabledRaw === true || String(enabledRaw).toLowerCase() === "true" || String(enabledRaw) === "1";
  const authMode = String(input.authMode ?? previous?.authMode ?? "sso").trim().toLowerCase() === "password" ? "password" : "sso";
  return {
    site: String(input.site ?? previous?.site ?? "").trim(),
    enabled,
    authMode,
    baseUrl: baseUrl || CMSV6_DEFAULT_CONFIG.baseUrl,
    account: String(input.account ?? previous?.account ?? "").trim(),
    password: nextPassword || String(previous?.password ?? ""),
    jsession: nextSession || String(previous?.jsession ?? ""),
    language: String(input.language ?? previous?.language ?? "en").trim() || "en",
    mediaHost: mediaHost || CMSV6_DEFAULT_CONFIG.mediaHost,
    mediaPort: Number.isFinite(mediaPort) && mediaPort > 0 ? Math.floor(mediaPort) : CMSV6_DEFAULT_CONFIG.mediaPort,
    backupBaseUrl: backupBaseUrl && backupBaseUrl !== (baseUrl || CMSV6_DEFAULT_CONFIG.baseUrl) ? backupBaseUrl : "",
    backupMediaHost: backupBaseUrl ? backupMediaHost : "",
    toMap: Number.isFinite(toMap) ? Math.floor(toMap) : 2,
    positioningProtocol: String(input.positioningProtocol ?? previous?.positioningProtocol ?? "JT/T808").trim() || "JT/T808",
    videoProtocol: String(input.videoProtocol ?? previous?.videoProtocol ?? "JT/T1078").trim() || "JT/T1078",
    ...companyLinkField(input.companyLink === undefined ? previous?.companyLink : input.companyLink),
    updatedAt: new Date().toISOString()
  };
}

function companyLinkField(raw: unknown): { companyLink?: Cmsv6CompanyLink } {
  const link = normalizeCmsv6CompanyLink(raw);
  return link ? { companyLink: link } : {};
}

export function parseCmsv6Config(raw: string | null | undefined): Cmsv6PlatformConfig | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    return normalizeCmsv6Config(parsed);
  } catch {
    return null;
  }
}
