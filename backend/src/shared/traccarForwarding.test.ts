import { describe, expect, it } from "vitest";
import { buildTraccarForwardUrl, parseForwardAllowlist, syncTraccarForwarding } from "./traccarForwarding";

const ORIGIN = "https://vps-api.example";
const KEY = "k1";
const ours = buildTraccarForwardUrl(ORIGIN, KEY);

function fakeTraccar(devices: Array<Record<string, any>>) {
  const puts: Array<{ id: number; attributes: Record<string, unknown> }> = [];
  const fetcher = async (path: string, init?: RequestInit) => {
    if (path.startsWith("/api/devices?")) return { ok: true, status: 200, body: devices };
    const body = JSON.parse(String(init?.body ?? "{}"));
    puts.push({ id: body.id, attributes: body.attributes });
    return { ok: true, status: 200, body };
  };
  return { fetcher, puts };
}

describe("traccar forwarding sync", () => {
  it("matches devices by registration inside the name or by IMEI", async () => {
    const { fetcher, puts } = fakeTraccar([
      { id: 5, name: "SHACKMAN UA 822EC", uniqueId: "111", attributes: {} },
      { id: 6, name: "SHACKMAN UA 823EC", uniqueId: "868166051234567", attributes: {} },
      { id: 7, name: "OTHER", uniqueId: "222", attributes: {} }
    ]);
    await syncTraccarForwarding(fetcher, { vpsOrigin: ORIGIN, key: KEY, allowlist: parseForwardAllowlist("822EC, 868166051234567") });
    expect(puts.map((p) => p.id)).toEqual([5, 6]);
  });

  it("builds a url-forwarder template with the key and placeholders", () => {
    expect(ours).toContain("/ingest/traccar-position?k=k1&deviceId={deviceId}&fixTime={fixTime}&lat={latitude}");
    expect(ours).toContain("attributes={attributes}");
  });

  it("parses allowlists", () => {
    expect(parseForwardAllowlist("all")).toBe("all");
    expect(parseForwardAllowlist("21, 7, UA 822EC, 868166051234567")).toEqual({ ids: new Set([21, 7]), terms: ["ua822ec", "868166051234567"] });
    expect(parseForwardAllowlist("")).toEqual({ ids: new Set(), terms: [] });
  });

  it("adds to allowed devices, removes only our url, and leaves foreign targets alone", async () => {
    const { fetcher, puts } = fakeTraccar([
      { id: 21, name: "pilot", attributes: { speedLimit: 50 } },
      { id: 22, name: "was on", attributes: { "forward.url": ours } },
      { id: 23, name: "foreign", attributes: { "forward.url": "https://other.example/x" } },
      { id: 24, name: "already", attributes: { "forward.url": ours } }
    ]);
    const result = await syncTraccarForwarding(fetcher, { vpsOrigin: ORIGIN, key: KEY, allowlist: parseForwardAllowlist("21, 23, 24") });
    expect(result).toEqual({ added: 1, removed: 1, failed: 0 });
    expect(puts).toEqual([
      { id: 21, attributes: { speedLimit: 50, "forward.url": ours } },
      { id: 22, attributes: {} }
    ]);
  });
});
