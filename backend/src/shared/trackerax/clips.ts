import { CAMERA_EVENTS, EVENT_VIDEO_SECONDS, specsForEvent, type StreamaxAlertSpec } from "./alerts";
import { trackeraxDevice, TrackeraxError, trackeraxGet, trackeraxMedia, trackeraxMediaPath, trackeraxPost, type TrackeraxCallOptions } from "./client";
import { cameraEventView, isKeptClip, isWantedClip, startsAtEvent, viewOfChannel, viewOfNames, type ClipView } from "./clipViews";
import { channelOfView, type CameraViews } from "./devices";
import type { LinkedTenantAsset } from "./eventAlerts";
import { fromAccountTime, readAccountSetup, toAccountTime, type AccountSetup, type StreamaxEvent } from "./history";
import { movieResponse, recordPlayback, type PlaybackOptions } from "./playback";
import type { TrackeraxConfig } from "./secrets";

/**
 * Videos and photos of Streamax cameras for the Video Gallery. Vivi keeps its own list, per customer, and its own copy
 * of each file: the platform deletes old ones. Three things fill the list: clips of events, files the camera uploaded
 * by itself, and recordings somebody or a notification asked for, which Vivi fetches from the camera's card.
 */
export const CAMERA_CLIPS_TABLE_SQL =
  "CREATE TABLE IF NOT EXISTS camera_clips (id TEXT NOT NULL, tenant_id TEXT NOT NULL, asset_id TEXT NOT NULL, device_id TEXT NOT NULL, status TEXT NOT NULL, at TEXT NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (id, tenant_id))";

/**
 * waiting: still to be asked from the camera. requested: the camera is sending it. ready: on the platform.
 * saved: in Vivi's storage. duplicate: the same file is already listed under its event.
 */
export type ClipStatus = "waiting" | "requested" | "ready" | "saved" | "failed" | "duplicate";

export type Clip = {
  id: string;
  tenantId: string;
  assetId: string;
  platformDeviceId: string;
  status: ClipStatus;
  /** Time of the event, or the start of the recording. */
  atMs: number;
  updatedMs: number;
  /** "tracker": a notification of the tracker in the same vehicle. */
  origin: "event" | "camera" | "rule" | "request" | "tracker";
  /** Where the vehicle was, and who drove, when the tracker raised it. */
  location?: string;
  driver?: string;
  /** Notifications it belongs to; the first one is shown. */
  names: string[];
  kind: "video" | "image";
  channel?: number;
  /** What the filming camera looks at, where the vehicle's own wiring is known. */
  view?: ClipView;
  /** Where the file is on the platform. */
  path?: string;
  /** Part of the recording to fetch. */
  fromMs?: number;
  toMs?: number;
  smallFile?: boolean;
  createdMs: number;
  nextTryMs?: number;
  emptyAnswers?: number;
  failures?: number;
  /** The platform was asked to repeat the event's own upload. */
  retried?: boolean;
  /** The camera was asked for its recording list and had not answered yet: read it later instead of asking again. */
  listAsked?: { atMs: number; seq?: number; before: string };
  /** The camera is playing this clip for Vivi until then: another run must not start a second one on it. */
  playingUntilMs?: number;
  /** Start of the recording the camera is sending, to find it back in the platform's list. */
  recording?: string;
  /** Requests made together: one per camera view. */
  group?: string;
  requestedBy?: string;
  told?: boolean;
  error?: string;
  storageKey?: string;
  /** The bucket of `storageKey`, when it is not the default one. */
  bucket?: "track";
  /** Time of the first picture of the stored video, and its length. */
  filmedFromMs?: number;
  filmedSeconds?: number;
  /** Whether the stored video has sound. */
  sound?: boolean;
  contentType?: string;
  size?: number;
};

type ClipRow = { id: string; tenant_id: string; asset_id: string; device_id: string; status: string; at: string; updated_at: string; data: string };
type ClipDb = { prepare: (sql: string) => any };

const COLUMNS = "id, tenant_id, asset_id, device_id, status, at, updated_at, data";
const text = (value: unknown) => String(value ?? "").trim();
const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;

const fromRow = (row: ClipRow): Clip[] => {
  try {
    return [{
      ...JSON.parse(row.data),
      id: row.id,
      tenantId: row.tenant_id,
      assetId: row.asset_id,
      platformDeviceId: row.device_id,
      status: row.status as ClipStatus,
      atMs: Date.parse(row.at),
      updatedMs: Date.parse(row.updated_at)
    }];
  } catch {
    return [];
  }
};

export function clipStore(db: ClipDb, tenantId: string) {
  let ready: Promise<unknown> | null = null;
  const prepare = async (sql: string) => {
    ready ??= db.prepare(CAMERA_CLIPS_TABLE_SQL).run();
    await ready;
    return db.prepare(sql);
  };
  const read = async (where: string, params: unknown[]): Promise<Clip[]> => {
    const listed = await (await prepare(`SELECT ${COLUMNS} FROM camera_clips WHERE tenant_id = ? AND ${where}`)).bind(tenantId, ...params).all();
    return ((listed.results ?? []) as ClipRow[]).flatMap(fromRow);
  };
  return {
    /** Still to come from a camera; what a person asked for first. */
    pending: () => read("status IN ('waiting', 'requested') ORDER BY CASE WHEN id LIKE 'request:%' THEN 0 ELSE 1 END, at DESC LIMIT 500", []),
    ready: () => read("status = 'ready' ORDER BY at DESC LIMIT 200", []),
    /** The last time this camera filmed for another customer, or 0. Anything up to then is not this customer's. */
    otherCustomerUntil: async (deviceId: string): Promise<number> => {
      const row = await (await prepare("SELECT MAX(at) AS at FROM camera_clips WHERE device_id = ? AND tenant_id <> ?")).bind(deviceId, tenantId).all();
      return Date.parse(String(row.results?.[0]?.at ?? "")) || 0;
    },
    between: (fromMs: number, toMs: number, limit = 1000) =>
      read("at >= ? AND at <= ? ORDER BY at DESC LIMIT ?", [new Date(fromMs).toISOString(), new Date(toMs).toISOString(), limit]),
    get: async (id: string) => (await read("id = ?", [id]))[0] ?? null,
    group: (group: string) => read("id LIKE ?", [`request:${group}:%`]),
    put: async (clip: Clip) => {
      const { id, tenantId: _tenant, assetId, platformDeviceId, status, atMs, updatedMs: _updated, ...data } = clip;
      await (await prepare(`INSERT OR REPLACE INTO camera_clips (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`))
        .bind(id, tenantId, assetId, platformDeviceId, status, new Date(atMs).toISOString(), new Date().toISOString(), JSON.stringify(data))
        .run();
    }
  };
}
export type ClipStore = ReturnType<typeof clipStore>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const MAX_REQUEST_MS = 2 * MINUTE;
export const MAX_OPEN_REQUESTS = 20;
/** A camera that stays offline this long will have written over the recording. */
const GIVE_UP_MS = 7 * DAY;
/** How far back missing clips of events are fetched from the camera's card. */
export const RECOVERY_MS = 7 * DAY;
/** The platform fetches a new event's clip itself; only after this is it missing. */
const CLIP_ARRIVES_MS = 30 * MINUTE;

const clipNames = (event: StreamaxEvent, specs: StreamaxAlertSpec[]) => {
  const own = specsForEvent(specs, event).flatMap((spec) => spec.names);
  const known = CAMERA_EVENTS[event.type] ?? CAMERA_EVENTS[event.alertType];
  const names = [...own, ...(known ? [known] : [])];
  return names.length ? [...new Set(names)] : [event.title || "Camera event"];
};

const isPhoto = (event: StreamaxEvent) => /_capture$/.test(event.type) || /_capture$/.test(event.alertType);

/** Lists the clips of these events, and queues those that never arrived. `stores` are by tenant. */
const GALLERY_PAGES = 4;

/**
 * Events the platform already holds a video or photo for, from its camera gallery (newest first, last 7 days).
 * The general event list does not always say so, which left those clips waiting on the camera. Empty when the
 * gallery cannot be read: the camera is then asked as before.
 */
export async function loadGalleryEventIds(config: TrackeraxConfig, options?: TrackeraxCallOptions): Promise<Set<string>> {
  const ids = new Set<string>();
  try {
    for (let page = 1; page <= GALLERY_PAGES; page += 1) {
      const body = await trackeraxGet(config, "/cameras/events", { media: "all", page }, options);
      for (const item of (Array.isArray(body.items) ? body.items : []).map(record)) {
        if (item.has_video === true || Number(item.has_video) === 1 || Number(item.photos) > 0) ids.add(text(item.id));
      }
      if (!(Number(body.last_page) > page)) break;
    }
  } catch (error) {
    console.warn("Camera gallery not read:", (error as Error)?.message ?? error);
  }
  return ids;
}

export type VideoAccess = { mayDownload: boolean; problems: string[] };

/**
 * What the platform lets Vivi's account do with video. Listing recordings needs the right to view video, fetching
 * them the right to edit it. Null when the account could not be read: nothing is then held back.
 */
export async function readVideoAccess(config: TrackeraxConfig, options?: TrackeraxCallOptions): Promise<VideoAccess | null> {
  try {
    const user = await trackeraxGet(config, "/get_user_data", {}, options);
    const permissions = record(user.permissions);
    if (!Object.keys(permissions).length) return null;
    const may = (key: string, action: "view" | "edit") => record(permissions[key])[action] === true;
    const missing = ([["video", "view"], ["video", "edit"], ["camera", "view"], ["events", "view"], ["cameras_module", "view"]] as const).filter(([key, action]) => !may(key, action));
    const days = user.days_left == null ? NaN : Number(user.days_left);
    return {
      // Either right lets an event's clip be asked for again; recordings need the first.
      mayDownload: may("video", "edit") || may("cameras_module", "edit"),
      problems: [
        ...missing.map(([key, action]) => `no right ${key}.${action}`),
        ...(user.cameras_module === false ? ["the cameras module is off"] : []),
        ...(days <= 0 ? ["the account has expired"] : [])
      ]
    };
  } catch (error) {
    console.warn("Camera video rights not read:", (error as Error)?.message ?? error);
    return null;
  }
}

export async function collectEventClips(
  events: StreamaxEvent[],
  owners: Map<string, LinkedTenantAsset>,
  stores: (owner: LinkedTenantAsset) => ClipStore,
  now = Date.now()
): Promise<{ found: number; recovering: number }> {
  const byTenant = new Map<string, { owner: LinkedTenantAsset; events: StreamaxEvent[] }>();
  for (const event of events) {
    const owner = owners.get(event.platformDeviceId);
    if (!owner) continue;
    const entry = byTenant.get(owner.tenantId) ?? { owner, events: [] };
    entry.events.push(event);
    byTenant.set(owner.tenantId, entry);
  }
  const result = { found: 0, recovering: 0 };
  for (const { owner, events: own } of byTenant.values()) {
    const store = stores(owner);
    const times = own.map((event) => event.timeMs);
    const known = new Map((await store.between(Math.min(...times), Math.max(...times), 20_000)).map((clip) => [clip.id, clip]));
    const since = new Map<string, number>();
    for (const deviceId of new Set(own.map((event) => event.platformDeviceId))) since.set(deviceId, await store.otherCustomerUntil(deviceId));
    // Newest first: the card keeps those longest.
    for (const event of [...own].sort((a, b) => b.timeMs - a.timeMs)) {
      if (event.timeMs <= since.get(event.platformDeviceId)!) continue;
      const id = `event:${event.id}`;
      const current = known.get(id);
      const asset = owners.get(event.platformDeviceId)!.asset;
      const specs = owner.settings.devices[event.platformDeviceId]?.specs ?? [];
      const base: Clip = {
        id,
        tenantId: owner.tenantId,
        assetId: text(asset.id),
        platformDeviceId: event.platformDeviceId,
        status: "ready",
        atMs: event.timeMs,
        updatedMs: now,
        createdMs: current?.createdMs ?? now,
        origin: "event",
        names: clipNames(event, specs),
        kind: isPhoto(event) ? "image" : "video"
      };
      const video = (specsForEvent(specs, event)[0] ?? specs.find((spec) => spec.type === event.alertType || spec.type === event.type))?.video;
      // Ignition, speed and zones are worked out by a server: only what the camera itself noticed has a video here.
      const view = cameraEventView(event.type) ?? cameraEventView(event.alertType);
      if (!view) continue;
      // The platform was once told which camera to send. Footage of the wrong side is left there, and the right one fetched.
      const sentRight = isPhoto(event) || video?.channel === undefined || (video.channel > 0 && viewOfChannel(video.channel) === view);
      const channel = sentRight && video?.channel ? video.channel : view === "cabin" ? driverChannel(asset) : 1;
      if (event.hasClip && sentRight) {
        const unfinished = current && (["waiting", "requested"].includes(current.status) || (current.status === "failed" && !current.path) || (current.status === "ready" && !current.channel && !isPhoto(event)));
        if (current && !unfinished) continue;
        await store.put({ ...base, ...(isPhoto(event) ? {} : { channel }), path: `/events/${event.id}/attachment` });
        result.found += 1;
        continue;
      }
      const age = now - event.timeMs;
      if (current || isPhoto(event) || age < CLIP_ARRIVES_MS || age > RECOVERY_MS) continue;
      if (!video) continue;
      await store.put({
        ...base,
        status: "waiting",
        channel,
        fromMs: event.timeMs - EVENT_VIDEO_SECONDS * 1000,
        toMs: event.timeMs + EVENT_VIDEO_SECONDS * 1000
      });
      result.recovering += 1;
    }
  }
  return result;
}

const driverChannel = (asset: Record<string, unknown>) => Math.min(3, Math.max(1, Number(asset.channelCount) || 3));

const MEDIA_PAGES = 10;

export const TRIP_SNAP_NAME = "Trip Start Driver Snap";
/** A vehicle that stood still this long and moves again starts a trip. */
const TRIP_STOP_MS = 5 * MINUTE;
/** The camera's photo arrives within this time of the request. */
const TRIP_SNAP_WAIT_MS = 10 * MINUTE;
const isTripSnapMarker = (clip: Clip) => clip.id.startsWith("tripsnap:");

export type TripState = Record<string, { moving: boolean; sinceMs: number }>;

const isMoving = (asset: Record<string, unknown>, now: number) => {
  const seenMs = Math.max(Date.parse(text(asset.lastPosition)) || 0, Date.parse(text(asset.lastSeen)) || 0);
  return Number(asset.speed) > 5 && now - seenMs <= 10 * MINUTE;
};

/**
 * At every trip start the driver camera takes a photo. The request is remembered (hidden), so the photo that
 * arrives in the camera's gallery is shown as a Trip Start Driver Snap. Answers the devices that were asked.
 */
export async function takeTripStartSnaps(
  config: TrackeraxConfig,
  owners: LinkedTenantAsset[],
  storeOf: (owner: LinkedTenantAsset) => ClipStore,
  trips: TripState,
  now = Date.now(),
  takePhoto: (deviceId: string, channel: number) => Promise<Record<string, unknown>>
): Promise<string[]> {
  const asked: string[] = [];
  for (const owner of owners) {
    const deviceId = text(owner.asset.platformDeviceId);
    const moving = isMoving(owner.asset, now);
    const before = trips[deviceId];
    if (!before || before.moving !== moving) trips[deviceId] = { moving, sinceMs: now };
    if (!before || before.moving || !moving || now - before.sinceMs < TRIP_STOP_MS) continue;
    const channel = driverChannel(owner.asset);
    const answer = await takePhoto(deviceId, channel).catch((error) => ({ ok: false, error: String((error as Error)?.message ?? error) }));
    if (answer.ok === false) {
      console.warn(`Trip start snap on device ${deviceId} refused: ${text(answer.error) || "no reason given"}`);
      continue;
    }
    await storeOf(owner).put({
      id: `tripsnap:${deviceId}:${now}`,
      tenantId: owner.tenantId,
      assetId: text(owner.asset.id),
      platformDeviceId: deviceId,
      status: "duplicate",
      atMs: now,
      updatedMs: now,
      createdMs: now,
      origin: "rule",
      names: [TRIP_SNAP_NAME],
      kind: "image",
      channel,
      fromMs: now - MINUTE,
      toMs: now + TRIP_SNAP_WAIT_MS
    });
    asked.push(deviceId);
  }
  return asked;
}

/**
 * When a recording was filmed, from a name like CH1_20261211134821_20261211135027_tx_clip_164921_6s.mp4: its start
 * and end in UTC, and for a cut the start of the cut in account time. The platform's own date is that of the upload.
 */
export function filmedAt(name: string, setup: AccountSetup): number {
  const [, from, , cut] = name.match(/(?:^|\/)ch\d_(\d{14})_(\d{14})[^/]*?(?:_clip_(\d{6})_\d+s)?\.\w+$/i) ?? [];
  if (!from) return NaN;
  const startMs = Date.parse(from.replace(/(....)(..)(..)(..)(..)(..)/, "$1-$2-$3T$4:$5:$6Z"));
  if (!cut || !Number.isFinite(startMs)) return startMs;
  const cutMs = fromAccountTime(`${toAccountTime(startMs, setup).slice(0, 10)} ${cut.replace(/(..)(..)(..)/, "$1:$2:$3")}`, setup);
  return cutMs < startMs - MINUTE ? cutMs + DAY : cutMs;
}

/** Files the camera uploaded by itself, without an event. */
export async function collectCameraFiles(
  config: TrackeraxConfig,
  owner: LinkedTenantAsset,
  store: ClipStore,
  now = Date.now(),
  options?: TrackeraxCallOptions
): Promise<number> {
  const deviceId = text(owner.asset.platformDeviceId);
  const [setup, sinceMs] = [await readAccountSetup(config, options), await store.otherCustomerUntil(deviceId)];
  let found = 0;
  for (let page = 1; page <= MEDIA_PAGES; page += 1) {
    const body = record(await trackeraxDevice(config, deviceId, "media", null, options, { page }));
    const files = (Array.isArray(body.data) ? body.data : []).map(record);
    const listed = files.flatMap((file) => {
      const name = text(file.file) || text(file.name);
      const path = trackeraxMediaPath(file.url);
      const sentMs = fromAccountTime(file.created_at, setup);
      const filmed = filmedAt(name, setup);
      const atMs = filmed <= sentMs && sentMs - filmed < 40 * DAY ? filmed : sentMs;
      const kind = text(file.type);
      const visible = kind === "image" || (kind === "video" && (file.playable !== false || file.convertible === true));
      return name && path && Number.isFinite(atMs) && atMs > sinceMs && visible ? [{ name, path, atMs, sentMs, kind: kind as "video" | "image" }] : [];
    });
    if (listed.length) {
      const times = listed.flatMap((file) => [file.atMs, file.sentMs]);
      const near = (await store.between(Math.min(...times) - 15 * MINUTE, Math.max(...times) + 5 * MINUTE, 20_000)).filter((clip) => clip.platformDeviceId === deviceId);
      for (const file of listed) {
        const id = `file:${deviceId}:${file.name}`;
        const known = near.find((clip) => clip.id === id);
        if (known && !["ready", "duplicate"].includes(known.status)) continue;
        const channel = Number(file.name.match(/(?:^|[^a-z])ch[_-]?(\d)(?!\d)/i)?.[1]) || undefined;
        const tripSnap = file.kind === "image" && near.some((clip) => isTripSnapMarker(clip) && file.atMs >= clip.fromMs! && file.atMs <= clip.toMs!);
        // The file of an event or a request lies in the same folder; it is listed under that already.
        const twins = near.filter((clip) =>
          !isTripSnapMarker(clip) && clip.origin !== "camera" && clip.kind === file.kind && (!channel || !clip.channel || clip.channel === channel)
          && file.atMs >= (clip.fromMs ?? clip.atMs) - 2 * MINUTE && file.atMs <= (clip.toMs ?? clip.atMs) + 2 * MINUTE);
        const own = twins.find((clip) => startsAtEvent(file.atMs, clip.atMs));
        // Until the event has its own video, this file is the only one there is to see.
        const same = twins.some((clip) => ["ready", "saved"].includes(clip.status));
        const names = own ? own.names : [tripSnap ? TRIP_SNAP_NAME : file.kind === "image" ? "Camera photo" : "Camera recording"];
        const status = same ? "duplicate" : "ready";
        // Not of an event the camera raised, or of the other side: Vivi neither lists nor copies it.
        if (!same && !isKeptClip({ origin: "camera", names, kind: file.kind, channel }, [TRIP_SNAP_NAME])) continue;
        if (known && (known.storageKey || (known.atMs === file.atMs && known.status === status && known.names[0] === names[0]))) continue;
        await store.put({
          id,
          tenantId: owner.tenantId,
          assetId: text(owner.asset.id),
          platformDeviceId: deviceId,
          status,
          atMs: file.atMs,
          updatedMs: now,
          createdMs: known?.createdMs ?? now,
          origin: "camera",
          names,
          kind: file.kind,
          ...(channel ? { channel } : {}),
          path: file.path
        });
        if (!same && !known) found += 1;
      }
    }
    if (!(Number(record(body.pagination).last_page) > page)) break;
  }
  return found;
}

type Recording = { channel: number; startMs: number; endMs: number; item: Record<string, unknown> };

/** "261209143000" → milliseconds; `offset` is how far that clock is ahead of UTC. */
const compactTime = (value: unknown, offsetMinutes: number) => {
  const match = text(value).match(/^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  return match ? Date.UTC(2000 + Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6])) - offsetMinutes * MINUTE : NaN;
};

const readRecordings = (body: Record<string, unknown>, setup: AccountSetup): Recording[] =>
  (Array.isArray(body.items) ? body.items : []).map(record).flatMap((item) => {
    const utc = [compactTime(item.utc_start, 0), compactTime(item.utc_end, 0)];
    const [startMs, endMs] = utc.every(Number.isFinite) ? utc : [compactTime(item.start, setup.offsetMinutes), compactTime(item.end, setup.offsetMinutes)];
    return Number.isFinite(startMs) && endMs > startMs ? [{ channel: Number(item.channel) || 0, startMs, endMs, item }] : [];
  });

const pick = (item: Record<string, unknown>, ...names: string[]) => names.map((name) => item[name]).find((value) => value !== undefined && value !== null && value !== "");

/** The recordings to fetch: those that cover the wanted time, in the wanted quality when the camera keeps both. */
export function chooseRecordings(list: Recording[], clip: Pick<Clip, "channel" | "fromMs" | "toMs" | "smallFile"> & Partial<Pick<Clip, "origin">>): Recording[] {
  const covering = list.filter((row) => (!row.channel || row.channel === clip.channel) && row.startMs < clip.toMs! && row.endMs > clip.fromMs!);
  const stream = (row: Recording) => Number(pick(row.item, "stream_type", "streamType")) || 0;
  // The camera sends the whole file around the wanted seconds: over 100 MB in full quality. Only a person's request is worth that.
  const wanted = clip.smallFile || clip.origin === "event" || clip.origin === "tracker" ? 2 : 1;
  const inQuality = covering.filter((row) => stream(row) === wanted);
  const chosen = inQuality.length ? inQuality : covering;
  return chosen
    .filter((row, index) => chosen.findIndex((other) => other.startMs === row.startMs) === index)
    .sort((a, b) => a.startMs - b.startMs)
    .slice(0, 4);
}

export type ClipWork = {
  config: TrackeraxConfig;
  options?: TrackeraxCallOptions;
  pollMs?: number;
  waitMs?: number;
  /** Whether this camera is still the one of this customer's asset. */
  owns: (clip: Clip) => boolean;
  /** False when the platform refuses every download: cameras are then not asked, which would only use SIM data. */
  mayDownload?: boolean;
  /** Copies a file into Vivi's storage. Without one, the platform's copy stays in use. */
  save?: (clip: Clip, file: Response) => Promise<{ storageKey: string; bucket?: "track"; size: number; contentType: string }>;
  /** Plays the wanted seconds and stores them, instead of having the camera upload whole files. Needs `save`. */
  playback?: PlaybackOptions;
  /** Camera channels per device. The platform refuses a channel that is not among them. */
  views?: Map<string, CameraViews>;
  /** Whether this camera already has a stored video of another moment with exactly this size. */
  sameSize?: (clip: Clip, size: number) => Promise<boolean>;
  /** Told before the camera starts to play. */
  onPlaying?: (clip: Clip) => Promise<void>;
  now?: number;
};

const later = (clip: Clip, now: number, ms: number): Clip => ({ ...clip, nextTryMs: now + ms });
const failed = (clip: Clip, error: string): Clip => ({ ...clip, status: "failed", error });

/** Asks the camera what it recorded, then for the recordings themselves. Returns the clips to store. */
export async function askCamera(work: ClipWork, clip: Clip): Promise<Clip[]> {
  const { config, options } = work;
  const now = work.now ?? Date.now();
  const eventId = clip.id.match(/^event:(\d+)$/)?.[1];
  if (eventId && !clip.retried && !work.playback) {
    const answer = await trackeraxPost(config, "/events/video_retry", { id: Number(eventId) }, options).catch((error) => {
      if (error instanceof TrackeraxError && !error.refused && error.status !== 502) throw error;
      return { ok: 0 } as Record<string, unknown>;
    });
    const accepted = answer.ok === true || Number(answer.ok) === 1;
    // The platform links the file by itself; when it does not, the recording is fetched below.
    if (accepted) return [later({ ...clip, retried: true }, now, HOUR)];
    clip = { ...clip, retried: true };
  }
  const tooOld = now - clip.createdMs > GIVE_UP_MS;
  const setup = await readAccountSetup(config, options);
  // A slow camera answers after the wait: its list is read on the next run, not asked for again.
  const pending = clip.listAsked && now - clip.listAsked.atMs < 10 * MINUTE ? clip.listAsked : null;
  const before = pending ? pending.before : text(record(await trackeraxDevice(config, clip.platformDeviceId, "video/recording_list", null, options)).received_at);
  const asked = pending
    ? { ok: true, seq: pending.seq }
    : record(
        await trackeraxDevice(config, clip.platformDeviceId, "video/recording_list_start", {
          channel: clip.channel ?? 1,
          start_time: toAccountTime(clip.fromMs! - MINUTE, setup),
          end_time: toAccountTime(clip.toMs! + MINUTE, setup)
        }, options)
      );
  const askedAt = pending ? pending.atMs : now;
  const offline = (why: string) => {
    // Says why a video keeps waiting: the camera refused the list, or did not answer in time.
    console.warn(`Camera video ${clip.id} (device ${clip.platformDeviceId}, channel ${clip.channel ?? 1}): ${why}`);
    // A right the account lacks does not come back in minutes: asking on would only use the vehicle's SIM data.
    const wait = /permission/i.test(why) ? 30 * MINUTE : 10 * MINUTE;
    return tooOld ? [failed(clip, "The camera was not online in time to send this video.")] : [later(clip, now, wait)];
  };
  if (asked.ok === false) return offline(`recording list refused: ${text(asked.error) || text(asked.message) || "no reason given"}`);

  let answer: Record<string, unknown> | null = null;
  for (const deadline = Date.now() + (work.waitMs ?? 20_000); ; ) {
    const body = record(await trackeraxDevice(config, clip.platformDeviceId, "video/recording_list", null, options));
    const mine = asked.seq != null && body.seq != null ? Number(asked.seq) === Number(body.seq) : text(body.received_at) !== before;
    if (body.fresh !== false && mine && text(body.received_at)) {
      answer = body;
      break;
    }
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, work.pollMs ?? 2_000));
  }
  if (!answer) {
    if (tooOld) return offline("no recording list from the camera within the wait");
    console.warn(`Camera video ${clip.id} (device ${clip.platformDeviceId}): recording list not in yet, read again next run`);
    const seq = asked.seq == null ? undefined : Number(asked.seq);
    return [later({ ...clip, listAsked: { atMs: askedAt, before, ...(seq === undefined ? {} : { seq }) } }, now, 2 * MINUTE)];
  }
  clip = { ...clip, listAsked: undefined };

  const recordings = chooseRecordings(readRecordings(answer, setup), clip);
  if (!recordings.length) {
    const emptyAnswers = (clip.emptyAnswers ?? 0) + 1;
    // The recording in progress is listed only when the camera closes the file.
    return emptyAnswers >= 4 ? [failed({ ...clip, emptyAnswers }, "The camera has no recording of this time.")] : [later({ ...clip, emptyAnswers }, now, 15 * MINUTE)];
  }

  if (work.playback && work.save) return [await playClip({ ...work, save: work.save, playback: work.playback }, clip, recordings, setup, offline)];

  const out: Clip[] = [];
  for (const [index, recording] of recordings.entries()) {
    const start = Math.max(recording.startMs, clip.fromMs!);
    const end = Math.min(recording.endMs, clip.toMs!);
    const utcStart = text(recording.item.utc_start);
    const utcEnd = text(recording.item.utc_end);
    const reply = record(
      await trackeraxDevice(config, clip.platformDeviceId, "video/file_download_start", {
        channel: clip.channel ?? 1,
        start_time: toAccountTime(recording.startMs, setup),
        end_time: toAccountTime(recording.endMs, setup),
        media_type: Number(pick(recording.item, "media_type", "mediaType") ?? 0),
        stream_type: Number(pick(recording.item, "stream_type", "streamType") ?? 0),
        storage_type: Number(pick(recording.item, "storage_type", "storageType") ?? 0),
        ...(utcStart && utcEnd ? { utc_start: utcStart, utc_end: utcEnd } : {}),
        ...(Number(pick(recording.item, "file_size", "fileSize")) > 0 ? { file_size: Number(pick(recording.item, "file_size", "fileSize")) } : {}),
        ...(start > recording.startMs || end < recording.endMs ? { clip_start: toAccountTime(start, setup), clip_end: toAccountTime(end, setup) } : {})
      }, options)
    );
    const accepted = reply.ok !== false || /already/i.test(text(reply.error));
    // The queue of this camera or the day's limit is full: the rest is asked later.
    if (!accepted) return out.length ? out : offline(`download refused: ${text(reply.error) || "no reason given"}`);
    out.push({
      ...clip,
      id: index ? `${clip.id}:part${index + 1}` : clip.id,
      status: "requested",
      atMs: eventId ? clip.atMs : start,
      recording: String(recording.startMs),
      nextTryMs: now + 2 * MINUTE
    });
  }
  return out;
}

const PLAY_FAILURES = 6;
/** Played on after the wanted seconds, so that the last one is complete. */
const PLAY_MARGIN_MS = 2_000;
const CAMERAS_AT_ONCE = 4;

/** Plays the wanted seconds from the camera's card and stores them as one video. */
async function playClip(
  work: ClipWork & Required<Pick<ClipWork, "save" | "playback">>,
  clip: Clip,
  recordings: Recording[],
  setup: AccountSetup,
  offline: (why: string) => Clip[]
): Promise<Clip> {
  const now = work.now ?? Date.now();
  // Cameras play a file from its first second whatever time is asked. The file that starts last before the wanted
  // seconds costs the least SIM data to get there.
  const before = recordings.filter((row) => row.startMs <= clip.fromMs! && row.endMs > clip.fromMs!);
  const first = before[before.length - 1] ?? recordings[0];
  const start = Math.max(first.startMs, clip.fromMs!);
  const end = Math.min(Math.max(...recordings.map((row) => row.endMs)), clip.toMs!);
  const seconds = Math.max(1, Math.round((end - start) / 1000));
  const number = (...names: string[]) => Number(pick(first.item, ...names) ?? 0);
  const skipSeconds = (start - first.startMs) / 1000;
  const playing = { ...clip, playingUntilMs: now + (skipSeconds + seconds) * 2_000 + 2 * MINUTE };
  await work.onPlaying?.(playing);
  const again = (why: string): Clip => {
    const failures = (clip.failures ?? 0) + 1;
    const [waiting] = offline(`playback: ${why}`);
    return failures >= PLAY_FAILURES ? failed({ ...clip, failures }, "The camera did not send this video.") : { ...waiting, failures };
  };
  const result = await recordPlayback(work.config, {
    deviceId: clip.platformDeviceId,
    channel: clip.channel ?? 1,
    startTime: toAccountTime(first.startMs, setup),
    endTime: toAccountTime(end + PLAY_MARGIN_MS, setup),
    skipSeconds,
    seconds,
    mediaType: number("media_type", "mediaType"),
    streamType: number("stream_type", "streamType"),
    storageType: number("storage_type", "storageType")
  }, { ...work.options, ...work.playback }).catch((error) => ({ refused: String((error as Error)?.message ?? error) }));
  if ("busy" in result) {
    console.log(`Camera video ${clip.id} (device ${clip.platformDeviceId}) waits: the camera is being watched live`);
    return later(clip, now, 5 * MINUTE);
  }
  if ("refused" in result) return again(result.refused);
  // Two different moments never make the same file: this would be footage of another event.
  const size = result.parts.reduce((sum, part) => sum + part.length, 0);
  if (await work.sameSize?.(clip, size)) return again("the platform sent the video of another moment");
  // Counted like a refusal: every new try has the camera send the video again over its SIM.
  const stored = await work.save(clip, movieResponse(result.parts)).catch((error) => String((error as Error)?.message ?? error));
  if (typeof stored === "string") return again(stored);
  console.log(`Camera video saved: ${clip.id} (device ${clip.platformDeviceId}, ${Math.round(result.seconds)} s, ${stored.size} bytes, ${result.sound ? "with" : "no"} sound)`);
  return { ...clip, ...stored, sound: result.sound, filmedFromMs: Math.round(first.startMs + result.from * 1000), filmedSeconds: result.seconds, kind: "video", status: "saved", atMs: clip.origin === "request" ? start : clip.atMs };
}

const RETRY_CODES = new Set(["timeout_upload", "timeout_waiting", "send_failed", "broken", "quota", "upload_failed"]);

/** Clips the camera is sending: which of them arrived. */
export async function checkUploads(work: ClipWork, deviceId: string, clips: Clip[]): Promise<Clip[]> {
  const now = work.now ?? Date.now();
  const setup = await readAccountSetup(work.config, work.options);
  const body = record(await trackeraxDevice(work.config, deviceId, "video/downloads", null, work.options));
  const items = (Array.isArray(body.items) ? body.items : []).map(record);
  return clips.flatMap((clip): Clip[] => {
    const item = items.find((row) => {
      const utc = compactTime(row.utc_start, 0);
      const start = Number.isFinite(utc) ? utc : fromAccountTime(row.start_time, setup);
      return Number(row.channel) === clip.channel && Math.abs(start - Number(clip.recording)) < 2_000;
    });
    const again = (reason: string): Clip[] => {
      const failures = (clip.failures ?? 0) + 1;
      return [failures >= 3 ? failed({ ...clip, failures }, reason) : later({ ...clip, status: "waiting", failures }, now, 15 * MINUTE)];
    };
    if (!item) {
      // The platform forgets a request after a day.
      return now - clip.updatedMs > 26 * HOUR ? again("The camera did not send this video.") : [];
    }
    const path = trackeraxMediaPath(item.url);
    if (text(item.status) === "done" && path) return [{ ...clip, status: "ready", path }];
    if (text(item.status) !== "failed") return [];
    return RETRY_CODES.has(text(item.error_code)) ? again("The camera did not send this video.") : [failed(clip, "The camera refused to send this video.")];
  });
}

/** Copies a file into Vivi's storage. */
export async function saveClip(work: ClipWork & Required<Pick<ClipWork, "save">>, clip: Clip, listed: Clip[]): Promise<Clip> {
  const now = work.now ?? Date.now();
  const file = await trackeraxMedia(work.config, clip.path!, null, work.options);
  if (file.status === 404) {
    await file.body?.cancel().catch(() => undefined);
    const failures = (clip.failures ?? 0) + 1;
    return failures >= 5 ? failed({ ...clip, failures }, "This video is no longer available.") : later({ ...clip, failures }, now, 10 * MINUTE);
  }
  const type = text(file.headers.get("content-type")).toLowerCase().split(";")[0];
  if (file.status !== 200 || /json|html/.test(type)) {
    await file.body?.cancel().catch(() => undefined);
    throw new TrackeraxError(`The Streamax server answered with an error (${file.status}) to a video.`, 502);
  }
  const stored = await work.save(clip, file);
  const kind = stored.contentType.startsWith("image/") ? "image" : "video";
  // The camera's own list holds event files too, sometimes with the time they were sent.
  const twin = clip.origin === "camera" && stored.size > 0 && listed.some((other) => other.id !== clip.id && other.platformDeviceId === clip.platformDeviceId && other.status === "saved" && other.size === stored.size);
  console.log(`Camera ${kind} saved: ${clip.id} (device ${clip.platformDeviceId}, ${stored.size} bytes)`);
  return { ...clip, ...stored, kind, status: twin ? "duplicate" : "saved" };
}

/** An event's video as the platform made it: compressed again, and without sound. */
const isCompressed = (clip: Clip, now: number) => clip.origin === "event" && clip.kind === "video" && !clip.storageKey && (clip.failures ?? 0) < PLAY_FAILURES && Boolean(clip.channel) && now - clip.atMs < RECOVERY_MS;

const ASKS_PER_RUN = 5;
const SAVES_PER_RUN = 6;

/** One round for one customer: ask cameras, look what arrived, save. Returns the requests that came to an end. */
export async function workOnClips(work: ClipWork, store: ClipStore, budget = { asks: ASKS_PER_RUN, saves: SAVES_PER_RUN }): Promise<Clip[]> {
  const now = work.now ?? Date.now();
  const ended: Clip[] = [];
  const due = (clip: Clip) => (clip.nextTryMs ?? 0) <= now;
  const all = await store.pending();
  const open = all.filter((clip) => due(clip) && work.owns(clip) && isWantedClip(clip));
  const put = async (clip: Clip) => {
    await store.put(clip);
    if (clip.origin === "request" && !clip.told && ["ready", "saved", "failed"].includes(clip.status)) ended.push(clip);
  };
  const attempt = async (what: () => Promise<void>) => {
    try {
      await what();
    } catch (error) {
      // Tried again in the next run: one camera must not stop the others.
      console.warn("Camera video failed:", String((error as Error)?.message ?? error));
    }
  };

  for (const clip of all) if (!work.owns(clip)) await put(failed(clip, "This camera is no longer linked to the asset."));

  // Queued before only the camera's own events were filmed: it must not send these over the vehicle's SIM any more.
  for (const clip of all) if (work.owns(clip) && !isWantedClip(clip)) await put(failed(clip, "Only videos the camera triggers itself are fetched."));

  const sending = new Map<string, Clip[]>();
  // With playback the originals are taken from the camera; files it still uploads appear on their own.
  for (const clip of work.playback ? [] : open) if (clip.status === "requested") sending.set(clip.platformDeviceId, [...(sending.get(clip.platformDeviceId) ?? []), clip]);
  for (const [deviceId, clips] of sending) await attempt(async () => {
    for (const clip of await checkUploads(work, deviceId, clips)) await put(clip);
  });

  // One question at a time per camera: it keeps only its last answer. What a person asked for goes first.
  const improvable = (clip: Clip) => Boolean(work.playback) && isCompressed(clip, now);
  const better = work.playback ? (await store.ready()).filter((clip) => improvable(clip) && due(clip) && work.owns(clip) && isWantedClip(clip)) : [];
  const toAsk = (clip: Clip) => clip.status === "waiting" || (Boolean(work.playback) && clip.status === "requested");
  const waiting = (work.mayDownload === false ? [] : [...open.filter(toAsk), ...better]).sort((a, b) => Number(b.origin === "request") - Number(a.origin === "request") || b.atMs - a.atMs);
  const began = Date.now();
  /** Cameras that did not answer in this run: their other clips need not be tried now. */
  const silent = new Set<string>();
  const takeClip = async (clip: Clip) => {
    if (work.playback && silent.has(clip.platformDeviceId)) return;
    // Playing takes as long as the video: the next run goes on before this one gets too old.
    if (budget.asks <= 0 || Date.now() - began > MAX_REQUEST_MS) return;
    if (work.playback) {
      // Playing takes minutes, so two runs can be at work together: look again at what the other one did.
      const current = [...(await store.pending()), ...(await store.ready()).filter(improvable)];
      const playing = current.some((other) => other.platformDeviceId === clip.platformDeviceId && (other.playingUntilMs ?? 0) > Date.now() - began + now);
      if (playing || !current.some((other) => other.id === clip.id && due(other))) return;
    }
    budget.asks -= 1;
    // Clips queued before the length was fixed at a few seconds still carry their old, longer window.
    const views = work.views?.get(clip.platformDeviceId);
    if (clip.origin === "request" && views?.channels.length && !views.channels.includes(clip.channel ?? 1)) {
      await put(failed(clip, "This vehicle has no such camera view."));
      return;
    }
    const channel = channelOfView(clip.channel ?? 1, views);
    const view = clip.origin === "event" ? viewOfNames(clip.names) : clip.origin === "tracker" ? viewOfChannel(clip.channel ?? 1) : null;
    if (view && viewOfChannel(channel, views) !== view) {
      // A road camera cannot show what the driver did, nor the other way round.
      await store.put(clip.status === "ready" ? { ...clip, view: viewOfChannel(channel, views), failures: PLAY_FAILURES } : failed(clip, "This vehicle has no such camera view."));
      return;
    }
    const wanted = clip.origin !== "request" ? { ...clip, channel, ...(view ? { view } : {}), fromMs: clip.atMs - EVENT_VIDEO_SECONDS * 1000, toMs: clip.atMs + EVENT_VIDEO_SECONDS * 1000 } : clip;
    await attempt(async () => {
      const asked = { ...wanted, ...(clip.status === "requested" ? { status: "waiting" as const } : {}) };
      const answers = await askCamera({
        ...work,
        onPlaying: (playing) => store.put(playing),
        sameSize: async (one, size) => (await store.between(now - RECOVERY_MS, now, 20_000)).some((other) =>
          other.id !== one.id && other.platformDeviceId === one.platformDeviceId && other.status === "saved" && other.size === size
          && (other.fromMs !== one.fromMs || other.channel !== one.channel))
      }, asked).catch(async (error) => {
        // For example a full download queue: the other clips go first.
        await store.put(later(clip, now, 10 * MINUTE));
        throw error;
      });
      if (work.playback && answers.some((next) => next.status === "waiting" && (next.failures ?? 0) === (clip.failures ?? 0) && (next.emptyAnswers ?? 0) === (clip.emptyAnswers ?? 0))) {
        // Cheap for everybody: no video was sent, so the cameras that are online keep their turns.
        silent.add(clip.platformDeviceId);
        budget.asks += 1;
      }
      for (const next of answers) {
        // A compressed copy stays visible until its original is here.
        if (clip.status !== "ready" || next.status === "saved") await put(next);
        else await store.put({ ...next, status: "ready", failures: next.status === "failed" ? PLAY_FAILURES : next.failures });
      }
    });
  };
  if (!work.playback) for (const clip of waiting) await takeClip(clip);
  else {
    // What a person asked for can be minutes long and is kept in memory: one at a time. Events are a few seconds.
    for (const clip of waiting.filter((row) => row.origin === "request")) await takeClip(clip);
    const cameras = [...new Set(waiting.map((clip) => clip.platformDeviceId))];
    const next = async (): Promise<void> => {
      for (let deviceId = cameras.shift(); deviceId; deviceId = cameras.shift()) {
        for (const clip of waiting) if (clip.origin !== "request" && clip.platformDeviceId === deviceId) await takeClip(clip);
      }
    };
    await Promise.all(Array.from({ length: CAMERAS_AT_ONCE }, next));
  }

  const { save } = work;
  if (!save) return ended;
  const ready = await store.ready();
  // Listed before only the camera's own events were kept: they would fill the list and hold up the others.
  for (const clip of ready) if (!isKeptClip(clip, [TRIP_SNAP_NAME])) await store.put(failed(clip, "Only videos the camera triggers itself are kept."));
  for (const clip of ready.filter((row) => isKeptClip(row, [TRIP_SNAP_NAME]) && row.path && due(row) && !improvable(row))) {
    if (budget.saves <= 0) break;
    budget.saves -= 1;
    await attempt(async () => {
      const near = clip.origin === "camera" ? await store.between(clip.atMs - DAY, clip.atMs + HOUR, 2_000) : [];
      try {
        await put(await saveClip({ ...work, save }, clip, near));
      } catch (error) {
        // Still playable from the platform; the next ones must not wait for it.
        await store.put(later(clip, now, 30 * MINUTE));
        throw error;
      }
    });
  }
  return ended;
}

/** One clip per view for a time somebody picked. */
export function requestedClips(input: {
  tenantId: string;
  asset: Record<string, unknown>;
  channels: number[];
  fromMs: number;
  toMs: number;
  smallFile?: boolean;
  group: string;
  origin: "request" | "rule" | "tracker";
  names: string[];
  requestedBy?: string;
  now?: number;
}): Clip[] {
  const now = input.now ?? Date.now();
  return input.channels.map((channel) => ({
    id: `${input.origin}:${input.group}:${channel}`,
    tenantId: input.tenantId,
    assetId: text(input.asset.id),
    platformDeviceId: text(input.asset.platformDeviceId),
    status: "waiting",
    atMs: input.fromMs,
    updatedMs: now,
    createdMs: now,
    origin: input.origin,
    names: input.names,
    kind: "video",
    channel,
    fromMs: input.fromMs,
    toMs: input.toMs,
    group: input.group,
    ...(input.smallFile ? { smallFile: true } : {}),
    ...(input.requestedBy ? { requestedBy: input.requestedBy } : {})
  }));
}

const encoder = new TextEncoder();
const toBase64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64Url = (value: string) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
/** Keeps these signatures apart from sign-in sessions and live video made with the same key. */
const signedText = (body: string) => encoder.encode(`camera-clip:${body}`);

/** A player cannot send the sign-in header: the address itself is the permission to see one clip. */
export async function signClipTicket(key: CryptoKey, tenantId: string, clipId: string, expiresAt: number): Promise<string> {
  const body = toBase64Url(encoder.encode(JSON.stringify([tenantId, clipId, expiresAt])));
  return `${body}.${toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, signedText(body))))}`;
}

export async function readClipTicket(key: CryptoKey, token: string, now = Date.now()): Promise<{ tenantId: string; clipId: string } | null> {
  try {
    const [body, signature, extra] = token.split(".");
    if (!body || !signature || extra !== undefined) return null;
    if (!(await crypto.subtle.verify("HMAC", key, fromBase64Url(signature), signedText(body)))) return null;
    const [tenantId, clipId, expiresAt] = JSON.parse(new TextDecoder().decode(fromBase64Url(body)));
    return Number(expiresAt) > now ? { tenantId: String(tenantId), clipId: String(clipId) } : null;
  } catch {
    return null;
  }
}

/** A file for the player, with seeking and without any header or address of where it came from. */
export function clipResponse(source: Response, contentType: string, downloadName: string): Response {
  if (source.status === 416) return new Response(null, { status: 416 });
  if (source.status !== 200 && source.status !== 206) return new Response(null, { status: source.status === 404 ? 404 : 502 });
  const headers: Record<string, string> = {
    "content-type": contentType,
    "cache-control": "private, max-age=3600",
    "accept-ranges": "bytes",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff"
  };
  for (const name of ["content-length", "content-range"]) {
    const value = source.headers.get(name);
    if (value) headers[name] = value;
  }
  if (downloadName) headers["content-disposition"] = `attachment; filename="${downloadName.replace(/[^A-Za-z0-9._-]+/g, "-")}"`;
  return new Response(source.body, { status: source.status, headers });
}
