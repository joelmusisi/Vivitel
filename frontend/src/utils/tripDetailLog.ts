/**
 * "Detailed trip" log for a period selected on the trip timeline: one line per thing that
 * happened, in time order (trip start, standing, departures, stops with each trip's distance,
 * notifications, trip end). Driving spans inside an ignition session are called "Trip n".
 */

export type DetailLogTrip = {
  start: string;
  end: string;
  driver?: string;
  segments?: Array<{ start: string; end: string; type: "moving" | "idle"; distanceKm?: number }>;
};

export type DetailLogEvent = {
  at: string;
  name: string;
  value?: string;
  location?: string;
  durationMinutes?: number;
};

type Entry = { ms: number; seq: number; lines: string[] };

export function formatDurationHms(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function buildTripDetailLog(args: {
  fromMs: number;
  toMs: number;
  vehicle: string;
  trips: DetailLogTrip[];
  events: DetailLogEvent[];
  /** Formats an ISO time for the log (the page passes its EAT formatter). */
  formatTime: (iso: string) => string;
  zoneLabel?: string;
}): string[] {
  const { fromMs, toMs, vehicle, trips, events, formatTime } = args;
  const zone = args.zoneLabel ? ` ${args.zoneLabel}` : "";
  const entries: Entry[] = [];
  let seq = 0;
  const add = (iso: string, ...lines: string[]) => {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms) || ms < fromMs || ms > toMs) return;
    entries.push({ ms, seq: seq++, lines: lines.map((line, i) => (i === 0 ? `${formatTime(iso)} ${line}` : `\t${line}`)) });
  };
  const span = (a: string, b: string) => formatDurationHms(Date.parse(b) - Date.parse(a));

  const sortedTrips = [...trips].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  for (const trip of sortedTrips) {
    const startMs = Date.parse(trip.start);
    const endMs = Date.parse(trip.end);
    if (!(endMs >= fromMs && startMs <= toMs)) continue;
    const driver = String(trip.driver ?? "").trim() || "Unknown";
    const segments = [...(trip.segments ?? [])].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    const driving = segments.filter((s) => s.type === "moving");
    const totalKm = driving.reduce((sum, s) => sum + Math.max(0, Number(s.distanceKm ?? 0)), 0);

    add(trip.start, "Trip start", `Vehicle ${vehicle}`, `Driver ${driver}`);
    let tripNo = 0;
    segments.forEach((segment, index) => {
      const next = segments[index + 1];
      if (segment.type === "idle") {
        if (next?.type === "moving") add(segment.end, `End of standing, duration ${span(segment.start, segment.end)}`);
        else if (!next) add(segment.start, "Standing with ignition on");
        return;
      }
      tripNo += 1;
      add(segment.start, "The vehicle departed");
      add(
        segment.end,
        `The vehicle stopped  Trip ${tripNo} distance of ${Math.max(0, Number(segment.distanceKm ?? 0)).toFixed(2)} km  Duration of ${span(segment.start, segment.end)}`
      );
    });
    add(
      trip.end,
      `Trip end  Duration of ${span(trip.start, trip.end)}  Distance of ${totalKm.toFixed(2)} km${driving.length > 1 ? `  (${driving.length} trips)` : ""}`
    );
  }

  for (const event of events) {
    const value = String(event.value ?? "").trim();
    const where = String(event.location ?? "").trim();
    const duration = Number(event.durationMinutes ?? 0) > 0 ? `  Duration of ${formatDurationHms(Number(event.durationMinutes) * 60_000)}` : "";
    add(event.at, `${event.name} occurred${value && value !== "0" ? `  Value of ${value}` : ""}${where && where !== "—" ? ` at "${where}"` : ""}${duration}`);
  }

  entries.sort((a, b) => a.ms - b.ms || a.seq - b.seq);
  return [
    `Select Period: from ${formatTime(new Date(fromMs).toISOString())}${zone} until ${formatTime(new Date(toMs).toISOString())}${zone}`,
    ...(entries.length ? entries.flatMap((entry) => entry.lines) : ["No trips or notifications in this period."])
  ];
}
