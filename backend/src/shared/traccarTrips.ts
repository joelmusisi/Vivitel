/**
 * Trips from stored Traccar positions, by Vivitel's ignition rules:
 *
 * - A trip is an ignition session. It opens on the first ignition-on fix and closes once
 *   ignition has been off for at least `ignitionOffMs` (30 s). Shorter off blips stay inside.
 * - Inside a trip, driving legs are split on stops: a leg ends once the vehicle has been
 *   stationary (ignition still on) for at least `stationaryMs` (30 s); the next movement
 *   starts a new leg. Idle time with ignition on stays inside the trip with no distance.
 * - A trip with ignition on but no movement is kept (0 km) so ignition time is recorded.
 *
 * Rows keep the shape of Traccar's /reports/trips, plus `segments` (moving / idle spans with
 * per-leg distance) that the trip timeline draws inside the ignition bar.
 */

export type StoredTraccarPosition = {
  deviceId: number;
  fixMs: number;
  lat: number;
  lon: number;
  /** Knots, as Traccar reports it. */
  speed: number;
  course?: number | null;
  motion?: boolean | null;
  ignition?: boolean | null;
  /** Metres, Traccar's odometer-like `totalDistance` attribute. */
  totalDistance?: number | null;
  address?: string | null;
};

export type TripSegment = {
  type: "moving" | "idle";
  start: string;
  end: string;
  /** Metres covered in this span (0 for idle). */
  distance: number;
};

export type TraccarTripRow = {
  deviceId: number;
  deviceName?: string;
  startTime: string;
  endTime: string;
  startLat: number;
  startLon: number;
  endLat: number;
  endLon: number;
  startAddress: string | null;
  endAddress: string | null;
  /** Metres (sum of the driving legs). */
  distance: number;
  /** Milliseconds, ignition on to ignition off. */
  duration: number;
  /** Milliseconds spent moving / idling with ignition on. */
  movingDuration: number;
  idleDuration: number;
  /** Knots. */
  maxSpeed: number;
  averageSpeed: number;
  segments: TripSegment[];
  source: "vps-forwarded";
};

export type TripRules = {
  /** Ignition must stay off this long to close a trip. */
  ignitionOffMs: number;
  /** Stationary this long (ignition on) ends a driving leg. */
  stationaryMs: number;
  /** A silence this long ends the trip at the last fix before it. */
  noDataMs: number;
  /** Above this speed (knots) the vehicle counts as moving. */
  movingSpeedKnots: number;
  /** Drop ignition sessions shorter than this with no movement (ignition noise). */
  minimalTripMs: number;
  /** false when the binding says ignition is not wired: movement then stands in for ignition. */
  useIgnition: boolean;
  /** Legs shorter than this are GPS drift / yard creep and count as standing. */
  minimalLegDistanceM: number;
};

export const VIVITEL_TRIP_RULES: TripRules = {
  ignitionOffMs: 30_000,
  stationaryMs: 30_000,
  noDataMs: 3_600_000,
  movingSpeedKnots: 1.6, // ~3 km/h, above parked GPS drift
  minimalTripMs: 30_000,
  useIgnition: true,
  minimalLegDistanceM: 100
};

const EARTH_RADIUS_M = 6_371_000;

function haversineM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Metres between two fixes: odometer when both have it, else straight-line distance. */
function stepDistanceM(a: StoredTraccarPosition, b: StoredTraccarPosition): number {
  const x = Number(a.totalDistance);
  const y = Number(b.totalDistance);
  if (a.totalDistance != null && b.totalDistance != null && Number.isFinite(x) && Number.isFinite(y) && y >= x && y - x < 200_000) {
    return y - x;
  }
  return haversineM(a.lat, a.lon, b.lat, b.lon);
}

const iso = (ms: number) => new Date(ms).toISOString();

export function computeTraccarTrips(
  positions: StoredTraccarPosition[],
  rules: TripRules = VIVITEL_TRIP_RULES
): TraccarTripRow[] {
  const sorted = [...positions].filter((p) => Number.isFinite(p.fixMs)).sort((a, b) => a.fixMs - b.fixMs);
  if (!sorted.length) return [];
  // Devices without an ignition input fall back to movement for "engine on".
  const hasIgnition = rules.useIgnition && sorted.some((p) => typeof p.ignition === "boolean");
  const isMoving = (p: StoredTraccarPosition) => Number(p.speed) > rules.movingSpeedKnots;
  const ignitionOn = (p: StoredTraccarPosition) => (hasIgnition ? p.ignition === true : isMoving(p));

  const trips: TraccarTripRow[] = [];
  let trip: StoredTraccarPosition[] | null = null;
  let offSince = -1; // index in `trip` of the first ignition-off fix of the current off run

  const finish = (points: StoredTraccarPosition[]) => {
    if (!points.length) return;
    const first = points[0];
    const last = points[points.length - 1];
    const segments: TripSegment[] = [];
    let legStart = -1; // index of the first moving fix of the open leg
    let stillSince = -1; // index of the first stationary fix after the leg's last movement
    let idleStart = 0;
    const closeLeg = (endIdx: number) => {
      if (legStart < 0) return;
      if (legStart > idleStart) {
        segments.push({ type: "idle", start: iso(points[idleStart].fixMs), end: iso(points[legStart].fixMs), distance: 0 });
      }
      let distance = 0;
      for (let i = legStart + 1; i <= endIdx; i += 1) distance += stepDistanceM(points[i - 1], points[i]);
      segments.push({ type: "moving", start: iso(points[legStart].fixMs), end: iso(points[endIdx].fixMs), distance: Math.round(distance) });
      idleStart = endIdx;
      legStart = -1;
      stillSince = -1;
    };
    for (let i = 0; i < points.length; i += 1) {
      const p = points[i];
      if (isMoving(p)) {
        // Start the leg at the fix the vehicle pulled away from.
        if (legStart < 0) legStart = Math.max(idleStart, i - 1);
        stillSince = -1;
        continue;
      }
      if (legStart < 0) continue;
      if (stillSince < 0) stillSince = i;
      if (p.fixMs - points[stillSince].fixMs >= rules.stationaryMs) closeLeg(stillSince);
    }
    closeLeg(stillSince >= 0 ? stillSince : points.length - 1);
    if (last.fixMs > points[idleStart].fixMs) {
      segments.push({ type: "idle", start: iso(points[idleStart].fixMs), end: iso(last.fixMs), distance: 0 });
    }
    // Drift legs become standing time; neighbouring standing spans merge into one.
    const normalized: TripSegment[] = [];
    for (const segment of segments) {
      const asIdle = segment.type === "moving" && segment.distance < rules.minimalLegDistanceM
        ? { ...segment, type: "idle" as const, distance: 0 }
        : segment;
      const prev = normalized[normalized.length - 1];
      if (prev && prev.type === "idle" && asIdle.type === "idle") prev.end = asIdle.end;
      else normalized.push({ ...asIdle });
    }
    segments.splice(0, segments.length, ...normalized);

    const duration = Math.max(0, last.fixMs - first.fixMs);
    const moving = segments.filter((s) => s.type === "moving");
    const distance = moving.reduce((sum, s) => sum + s.distance, 0);
    if (!moving.length && duration < rules.minimalTripMs) return;
    const movingDuration = moving.reduce((sum, s) => sum + (Date.parse(s.end) - Date.parse(s.start)), 0);
    // Speeds only from real legs, so drift spikes don't set the trip's max speed.
    const inLeg = (p: StoredTraccarPosition) => moving.some((s) => p.fixMs >= Date.parse(s.start) && p.fixMs <= Date.parse(s.end));
    const movingSpeeds = points.filter((p) => isMoving(p) && inLeg(p)).map((p) => Number(p.speed));
    trips.push({
      deviceId: first.deviceId,
      startTime: iso(first.fixMs),
      endTime: iso(last.fixMs),
      startLat: first.lat,
      startLon: first.lon,
      endLat: last.lat,
      endLon: last.lon,
      startAddress: first.address ?? null,
      endAddress: last.address ?? null,
      distance,
      duration,
      movingDuration,
      idleDuration: Math.max(0, duration - movingDuration),
      maxSpeed: movingSpeeds.length ? Math.max(...movingSpeeds) : 0,
      averageSpeed: movingSpeeds.length ? movingSpeeds.reduce((s, v) => s + v, 0) / movingSpeeds.length : 0,
      segments,
      source: "vps-forwarded"
    });
  };

  const closeTrip = (endExclusive: number) => {
    if (!trip) return;
    finish(trip.slice(0, Math.max(1, endExclusive)));
    trip = null;
    offSince = -1;
  };

  for (let i = 0; i < sorted.length; i += 1) {
    const p = sorted[i];
    const prev = sorted[i - 1];
    if (trip && prev && p.fixMs - prev.fixMs >= rules.noDataMs) {
      closeTrip(offSince >= 0 ? offSince + 1 : trip.length);
    }
    const on = ignitionOn(p);
    if (!trip) {
      if (on) {
        trip = [p];
        offSince = -1;
      }
      continue;
    }
    trip.push(p);
    if (on) {
      offSince = -1;
      continue;
    }
    if (offSince < 0) offSince = trip.length - 1;
    // Ignition off for 30 s: the trip ends where ignition went off.
    if (p.fixMs - trip[offSince].fixMs >= rules.ignitionOffMs) closeTrip(offSince + 1);
  }
  if (trip) {
    const open = trip as StoredTraccarPosition[];
    const lastFix = open[open.length - 1];
    // An off run that has lasted 30 s by the last fix closes; a shorter one is still in progress.
    const closed = offSince >= 0 && lastFix.fixMs - open[offSince].fixMs >= rules.ignitionOffMs;
    closeTrip(closed ? offSince + 1 : open.length);
  }
  return trips;
}
