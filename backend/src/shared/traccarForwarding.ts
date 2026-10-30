/**
 * Per-device Traccar position forwarding (US Traccar only). Traccar 6 reads `forward.url`
 * from device attributes; with the default url forwarder it GETs the URL with placeholders
 * filled per position. The Worker keeps allowed devices pointed at the VPS store and removes
 * only its own URL from devices taken off the list, so turning it off is a config change.
 */

type TraccarFetch = (path: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; body: any }>;

const FORWARD_ATTR = "forward.url";
const OUR_PATH = "/ingest/traccar-position";

export function buildTraccarForwardUrl(vpsOrigin: string, key: string): string {
  const origin = String(vpsOrigin ?? "").trim().replace(/\/+$/, "");
  return (
    `${origin}${OUR_PATH}?k=${encodeURIComponent(key)}` +
    "&deviceId={deviceId}&fixTime={fixTime}&lat={latitude}&lon={longitude}" +
    "&speed={speed}&course={course}&valid={valid}&address={address}&attributes={attributes}"
  );
}

export type ForwardAllowlist = "all" | { ids: Set<number>; terms: string[] };

/**
 * "" / "none" → no devices, "all" → every device, otherwise a comma list where each entry is
 * a Traccar id, an IMEI (uniqueId) or part of the device name (e.g. a registration "822EC").
 */
export function parseForwardAllowlist(raw: string | undefined): ForwardAllowlist {
  const text = String(raw ?? "").trim();
  if (text.toLowerCase() === "all") return "all";
  const entries = text.split(",").map((v) => v.trim()).filter((v) => v && v.toLowerCase() !== "none");
  const ids = new Set<number>();
  const terms: string[] = [];
  for (const entry of entries) {
    // Short numbers are Traccar ids; long digit strings are IMEIs.
    if (/^\d{1,9}$/.test(entry)) ids.add(Number(entry));
    else terms.push(entry.toLowerCase().replace(/\s+/g, ""));
  }
  return { ids, terms };
}

function isAllowed(allowlist: ForwardAllowlist, device: Record<string, any>): boolean {
  if (allowlist === "all") return true;
  if (allowlist.ids.has(Number(device?.id))) return true;
  const uniqueId = String(device?.uniqueId ?? "").trim().toLowerCase();
  const name = String(device?.name ?? "").toLowerCase().replace(/\s+/g, "");
  return allowlist.terms.some((term) => term === uniqueId || (term.length >= 4 && name.includes(term)));
}

export async function syncTraccarForwarding(
  traccarFetch: TraccarFetch,
  opts: { vpsOrigin: string; key: string; allowlist: ForwardAllowlist }
): Promise<{ added: number; removed: number; failed: number }> {
  const result = { added: 0, removed: 0, failed: 0 };
  if (!opts.key || !opts.vpsOrigin) return result;
  const desired = buildTraccarForwardUrl(opts.vpsOrigin, opts.key);
  const list = await traccarFetch("/api/devices?all=true");
  if (!list.ok || !Array.isArray(list.body)) return result;

  for (const device of list.body as Array<Record<string, any>>) {
    const id = Number(device?.id);
    const attrs = { ...(device?.attributes ?? {}) } as Record<string, unknown>;
    const current = String(attrs[FORWARD_ATTR] ?? "");
    const wanted = isAllowed(opts.allowlist, device);
    let change: "add" | "remove" | null = null;
    if (wanted && current !== desired) {
      // Never overwrite someone else's forward target.
      if (current && !current.includes(OUR_PATH)) continue;
      attrs[FORWARD_ATTR] = desired;
      change = "add";
    } else if (!wanted && current.includes(OUR_PATH)) {
      delete attrs[FORWARD_ATTR];
      change = "remove";
    }
    if (!change) continue;
    const resp = await traccarFetch(`/api/devices/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...device, attributes: attrs })
    });
    if (!resp.ok) result.failed += 1;
    else if (change === "add") result.added += 1;
    else result.removed += 1;
  }
  return result;
}
