import { afterEach, describe, expect, it } from "vitest";
import { buildCmsv6HlsUrl, cmsv6ActiveEndpoints, cmsv6RawRequest, cmsv6UsingBackup, resetCmsv6Failover } from "./client";
import { CMSV6_DEFAULT_CONFIG, normalizeCmsv6Config, type Cmsv6PlatformConfig } from "./storage";

const config = (extra: Partial<Cmsv6PlatformConfig> = {}): Cmsv6PlatformConfig => ({
  ...CMSV6_DEFAULT_CONFIG,
  enabled: true,
  baseUrl: "https://fleetscontrol.com",
  mediaHost: "fleetscontrol.com",
  mediaPort: 6604,
  ...extra
});

const ok = () => ({ ok: true, status: 200, text: async () => JSON.stringify({ result: 0 }) });

afterEach(() => {
  resetCmsv6Failover();
  delete (globalThis as any).fetch;
});

describe("cmsv6 backup server", () => {
  it("never touches a backup when none is set (ZA / Karongo unchanged)", async () => {
    const hosts: string[] = [];
    (globalThis as any).fetch = async (url: string) => {
      hosts.push(new URL(url).host);
      throw new Error("down");
    };
    const result = await cmsv6RawRequest(config(), "StandardApiAction_queryUserVehicle");
    expect(result.ok).toBe(false);
    expect(hosts).toEqual(["fleetscontrol.com"]);
    expect(result).not.toHaveProperty("httpStatus");
  });

  it("retries on the backup when the main server is down, then stays on it", async () => {
    const hosts: string[] = [];
    (globalThis as any).fetch = async (url: string) => {
      const host = new URL(url).host;
      hosts.push(host);
      if (host === "fleetscontrol.com") throw new Error("connect ECONNREFUSED");
      return ok();
    };
    const cfg = config({ backupBaseUrl: "https://203.0.113.10:8088", backupMediaHost: "203.0.113.10" });
    expect((await cmsv6RawRequest(cfg, "StandardApiAction_queryUserVehicle")).ok).toBe(true);
    expect(cmsv6UsingBackup(cfg)).toBe(true);
    expect((await cmsv6RawRequest(cfg, "StandardApiAction_queryUserVehicle")).ok).toBe(true);
    expect(hosts).toEqual(["fleetscontrol.com", "203.0.113.10:8088", "203.0.113.10:8088"]);
    expect(cmsv6ActiveEndpoints(cfg)).toEqual({ baseUrl: "https://203.0.113.10:8088", mediaHost: "203.0.113.10" });
    expect(buildCmsv6HlsUrl(cfg, "s", "020262202631")).toContain("http://203.0.113.10:6604/");
  });

  it("does not fail over on a normal platform answer (wrong password, no session)", async () => {
    const hosts: string[] = [];
    (globalThis as any).fetch = async (url: string) => {
      hosts.push(new URL(url).host);
      return { ok: true, status: 200, text: async () => JSON.stringify({ result: 3 }) };
    };
    const cfg = config({ backupBaseUrl: "https://203.0.113.10:8088" });
    const result = await cmsv6RawRequest(cfg, "StandardApiAction_login");
    expect(result.ok).toBe(false);
    expect(hosts).toEqual(["fleetscontrol.com"]);
    expect(cmsv6UsingBackup(cfg)).toBe(false);
  });

  it("stores the backup per site and drops one equal to the main address", () => {
    const saved = normalizeCmsv6Config({ baseUrl: "https://fleetscontrol.com", backupBaseUrl: "https://203.0.113.10:8088/" });
    expect(saved.backupBaseUrl).toBe("https://203.0.113.10:8088");
    expect(saved.backupMediaHost).toBe("203.0.113.10");
    expect(normalizeCmsv6Config({ baseUrl: "https://fleetscontrol.com", backupBaseUrl: "https://fleetscontrol.com" }).backupBaseUrl).toBe("");
    expect(normalizeCmsv6Config({ baseUrl: "https://gps.hboiot.com:8088" }).backupBaseUrl).toBe("");
  });
});
