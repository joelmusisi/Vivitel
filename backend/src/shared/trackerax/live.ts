import { TrackeraxError, trackeraxDevice, type TrackeraxCallOptions, type TrackeraxFetch } from "./client";
import type { TrackeraxConfig } from "./secrets";

/**
 * Live video of a Streamax device, relayed by Vivi. The platform's own video addresses carry the account
 * key and its name, so a browser only ever gets a Vivi address that opens one channel of one device.
 */
const START_WAIT_MS = 15_000;
const POLL_MS = 1_000;

const record = (value: unknown) => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

export async function openStreamaxLive(
  config: TrackeraxConfig,
  input: { deviceId: string; channel: number },
  options: TrackeraxCallOptions & { waitMs?: number; pollMs?: number } = {}
): Promise<void> {
  // Secondary stream, picture only: it uses far less of the vehicle's SIM data.
  const started = record(
    await trackeraxDevice(config, input.deviceId, "live_stream_start", { channel: input.channel, quality: "sd", media_type: 1 }, options)
  );
  if (started.ok === false) throw new TrackeraxError("The camera did not accept the live request. Check that it is online.", 409);

  const deadline = Date.now() + (options.waitMs ?? START_WAIT_MS);
  for (;;) {
    const status = record(await trackeraxDevice(config, input.deviceId, `live_stream_status/${input.channel}`, null, options));
    if (status.nak) throw new TrackeraxError("The camera refused this channel.", 409);
    // Opening the player before the first piece of video only makes it fail.
    if (Number(status.segments) >= 1) return;
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? POLL_MS));
  }
  // Nobody will watch: do not leave the camera uploading.
  await trackeraxDevice(config, input.deviceId, "live_stream_stop", { channel: input.channel }, options).catch(() => undefined);
  throw new TrackeraxError("No video arrived from the camera. It may be offline, asleep or on a weak signal.", 504);
}

const MEDIA_FILE = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(m3u8|ts|m4s|mp4)$/;
export const isLiveMediaFile = (file: string) => MEDIA_FILE.test(file);

const CONTENT_TYPE: Record<string, string> = {
  m3u8: "application/vnd.apple.mpegurl",
  ts: "video/mp2t",
  m4s: "video/iso.segment",
  mp4: "video/mp4"
};

/** File name only: drops the platform's address and the account key from a playlist entry. */
const localName = (address: string) => {
  const name = address.split(/[?#]/)[0].split("/").pop() ?? "";
  if (!isLiveMediaFile(name)) throw new TrackeraxError("The live playlist could not be read.", 502);
  return name;
};

export const rewriteLivePlaylist = (playlist: string) => {
  if (!playlist.trimStart().startsWith("#EXTM3U")) throw new TrackeraxError("The live playlist could not be read.", 502);
  return playlist
    .split(/\r?\n/)
    .map((line) => {
      if (!line.trim()) return line;
      if (!line.startsWith("#")) return localName(line.trim());
      return line.replace(/URI="([^"]*)"/g, (_match, address: string) => `URI="${localName(address)}"`);
    })
    .join("\n");
};

/** One playlist or piece of video, for an address whose signature was already checked. */
export async function relayLiveMedia(
  config: TrackeraxConfig,
  input: { deviceId: string; channel: number; file: string },
  fetchImpl: TrackeraxFetch = (url, init) => fetch(url, init)
): Promise<Response> {
  const notFound = () => new Response(null, { status: 404 });
  if (!isLiveMediaFile(input.file) || !/^\d+$/.test(input.deviceId)) return notFound();
  const url = new URL(`${config.baseUrl}/devices/${input.deviceId}/live_stream_proxy/${input.channel}/${input.file}`);
  url.searchParams.set("user_api_hash", config.apiHash);
  let upstream: Response;
  try {
    upstream = await fetchImpl(url.toString(), { method: "GET", redirect: "manual", signal: AbortSignal.timeout(20_000) });
  } catch {
    return new Response(null, { status: 504 });
  }
  // Only the video itself is passed on: no upstream headers and no error text.
  if (upstream.status !== 200) return new Response(null, { status: upstream.status === 404 ? 404 : 502 });
  const type = input.file.split(".").pop() ?? "";
  const headers = { "content-type": CONTENT_TYPE[type], "cache-control": "no-store", "access-control-allow-origin": "*" };
  if (type !== "m3u8") return new Response(upstream.body, { status: 200, headers });
  try {
    return new Response(rewriteLivePlaylist(await upstream.text()), { status: 200, headers });
  } catch {
    return new Response(null, { status: 502 });
  }
}

export type LiveTicket = { deviceId: string; channel: number; expiresAt: number };

const encoder = new TextEncoder();
const toBase64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64Url = (value: string) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
/** Keeps these signatures apart from sign-in sessions made with the same key. */
const signedText = (body: string) => encoder.encode(`streamax-live:${body}`);

/** The permission to watch travels in the address itself, so nothing has to be stored. */
export async function signLiveTicket(key: CryptoKey, ticket: LiveTicket): Promise<string> {
  const body = toBase64Url(encoder.encode(JSON.stringify([ticket.deviceId, ticket.channel, ticket.expiresAt])));
  return `${body}.${toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, signedText(body))))}`;
}

export async function readLiveTicket(key: CryptoKey, token: string, now = Date.now()): Promise<LiveTicket | null> {
  try {
    const [body, signature, extra] = token.split(".");
    if (!body || !signature || extra !== undefined) return null;
    if (!(await crypto.subtle.verify("HMAC", key, fromBase64Url(signature), signedText(body)))) return null;
    const [deviceId, channel, expiresAt] = JSON.parse(new TextDecoder().decode(fromBase64Url(body)));
    return Number(expiresAt) > now ? { deviceId: String(deviceId), channel: Number(channel), expiresAt: Number(expiresAt) } : null;
  } catch {
    return null;
  }
}
