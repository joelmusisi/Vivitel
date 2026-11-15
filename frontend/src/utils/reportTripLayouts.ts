/**
 * Trip-backed report layouts. Each Movement / Trip report name has its own table, so a
 * detailed report never shows the same data as a daily, monthly or summary one.
 *
 * Grain: "trip" (one row per trip), "day", "month", or "asset" (one row per asset, flat table).
 */

export type TripFact = {
  startMs: number;
  endMs: number;
  driver: string;
  departedFrom: string;
  arrivedAt: string;
  startLat: number | null;
  startLng: number | null;
  endLat: number | null;
  endLng: number | null;
  /** Trip duration, start to end. */
  durationMs: number;
  /** Time actually moving inside the trip. */
  movingMs: number;
  /** Time parked at the arrival location until the next departure. */
  standingAtLocationMs: number;
  nextDepartureMs: number | null;
  distanceKm: number;
  maxSpeedKph: number;
  avgSpeedKph: number;
  startOdometerKm: number | null;
  endOdometerKm: number | null;
  fuelUsedL: number;
  timeZone: string;
};

export type TripLayoutAsset = {
  assetDescription: string;
  registration: string;
  siteName: string;
  /** ISP / SIM serial number of the asset. */
  ispSerial?: string;
  employeeNo?: string;
};

export type TripLayoutFormat = {
  dateOnly: (ms: number) => string;
  timeOnly: (ms: number) => string;
  dateTime: (ms: number) => string;
  duration: (ms: number) => string;
};

export type TripLayoutId =
  | "dailyMovement"
  | "movementOverview"
  | "mileageDetail"
  | "mileageDaily"
  | "mileageMonthly"
  | "mileageSummary"
  | "tripDetailed"
  | "tripDaily"
  | "tripMonthly"
  | "tripLocation"
  | "tripLogbook";

export type TripLayoutGrain = "trip" | "day" | "month" | "asset";

const LAYOUT_BY_REPORT: Record<string, TripLayoutId> = {
  "Daily Movement Report": "dailyMovement",
  "Movement Overview Report": "movementOverview",
  "Mileage Detail Report": "mileageDetail",
  "Mileage Daily Monthly Report": "mileageDaily",
  "Mileage Monthly Report": "mileageMonthly",
  "Mileage Summary Report": "mileageSummary",
  "Detailed Trip Report": "tripDetailed",
  "Daily Trip Report": "tripDaily",
  "Monthly Trip Report": "tripMonthly",
  "Location Trip Report": "tripLocation",
  "Logbook Report": "tripLogbook"
};

/** The fixed layout of a Movement / Trip report, or null when the report is not trip-table backed. */
export const tripLayoutForReport = (category: string, reportName: string): TripLayoutId | null => {
  if (category !== "Movement Reports" && category !== "Trip Reports") return null;
  return LAYOUT_BY_REPORT[String(reportName ?? "").trim()] ?? null;
};

const GRAIN: Record<TripLayoutId, TripLayoutGrain> = {
  dailyMovement: "trip",
  movementOverview: "day",
  mileageDetail: "trip",
  mileageDaily: "day",
  mileageMonthly: "month",
  mileageSummary: "asset",
  tripDetailed: "trip",
  tripDaily: "day",
  tripMonthly: "month",
  tripLocation: "trip",
  tripLogbook: "trip"
};

export const tripLayoutGrain = (layout: TripLayoutId): TripLayoutGrain => GRAIN[layout];

const COLUMNS: Record<TripLayoutId, string[]> = {
  dailyMovement: [
    "Departure Date",
    "Driver",
    "Departure Time",
    "Departed From",
    "Driving Time (hh:mm:ss)",
    "Distance (km)",
    "Max Speed (km/h)",
    "Arrival Time",
    "Arrived At",
    "Next Departure",
    "Standing Time at Location (hh:mm:ss)"
  ],
  movementOverview: [
    "Date",
    "Trips",
    "First Departure",
    "Departed From",
    "Last Arrival",
    "Arrived At",
    "Driving Time (hh:mm:ss)",
    "Standing Time (hh:mm:ss)",
    "Distance (km)",
    "Max Speed (km/h)"
  ],
  mileageDetail: [
    "Date",
    "Driver",
    "Trip Start",
    "Start Location",
    "Start Odometer (km)",
    "Trip End",
    "End Location",
    "End Odometer (km)",
    "Distance (km)"
  ],
  mileageDaily: ["Date", "Trips", "Start Odometer (km)", "End Odometer (km)", "Distance (km)", "Driving Time (hh:mm:ss)"],
  mileageMonthly: [
    "Month",
    "Days Driven",
    "Trips",
    "Start Odometer (km)",
    "End Odometer (km)",
    "Distance (km)",
    "Avg. Distance per Day (km)"
  ],
  mileageSummary: [
    "Asset Description",
    "Registration Number",
    "Site",
    "Trips",
    "Start Odometer (km)",
    "End Odometer (km)",
    "Distance (km)",
    "Driving Time (hh:mm:ss)"
  ],
  tripDetailed: [
    "Date",
    "Driver",
    "Trip Start",
    "Start Location",
    "Trip End",
    "End Location",
    "Standing Time %",
    "Driving Time (hh:mm:ss)",
    "Standing Time (hh:mm:ss)",
    "Duration (hh:mm:ss)",
    "Distance (km)",
    "Avg. Speed (km/h)",
    "Max Speed (km/h)"
  ],
  tripDaily: [
    "Date",
    "Trips",
    "First Trip Start",
    "Last Trip End",
    "Driving Time (hh:mm:ss)",
    "Standing Time (hh:mm:ss)",
    "Duration (hh:mm:ss)",
    "Distance (km)",
    "Avg. Speed (km/h)",
    "Max Speed (km/h)"
  ],
  tripMonthly: [
    "Month",
    "Days Driven",
    "Trips",
    "Driving Time (hh:mm:ss)",
    "Standing Time (hh:mm:ss)",
    "Duration (hh:mm:ss)",
    "Distance (km)",
    "Avg. Speed (km/h)",
    "Max Speed (km/h)"
  ],
  tripLocation: [
    "Date",
    "Driver",
    "Start Location",
    "Departed",
    "End Location",
    "Arrived",
    "Time at End Location (hh:mm:ss)",
    "Distance (km)",
    "Duration (hh:mm:ss)"
  ],
  tripLogbook: [
    "Date",
    "Driver",
    "Trip Start",
    "Start Odometer (km)",
    "Start Location",
    "Trip End",
    "End Odometer (km)",
    "End Location",
    "Distance (km)",
    "Journey Type"
  ]
};

export const tripLayoutColumns = (layout: TripLayoutId): string[] => [...COLUMNS[layout]];

export const googleMapsUrl = (query: string) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;

const pointOf = (lat: number | null, lng: number | null) =>
  lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0)
    ? `${lat.toFixed(6)},${lng.toFixed(6)}`
    : "";

const odo = (value: number | null) => (value !== null && Number.isFinite(value) && value > 0 ? value.toFixed(1) : "—");
const km = (value: number) => value.toFixed(2);
const speed = (value: number) => Math.round(value).toString();
const text = (value: string) => value || "—";

/* ---- Optional columns the user can add to trip-level reports ---- */

export type TripExtraColumn = {
  id: string;
  /** Name in the column picker. */
  label: string;
  /** Column headings added to the table. */
  columns: string[];
  values: (fact: TripFact, asset: TripLayoutAsset, fmt: TripLayoutFormat) => string[];
};

export const TRIP_EXTRA_COLUMNS: TripExtraColumn[] = [
  {
    id: "asset",
    label: "Asset",
    columns: ["Asset Description", "Registration Number"],
    values: (_fact, asset) => [text(asset.assetDescription), text(asset.registration)]
  },
  { id: "avgSpeed", label: "Avg Speed", columns: ["Avg. Speed (km/h)"], values: (fact) => [fact.avgSpeedKph.toFixed(1)] },
  { id: "duration", label: "Duration", columns: ["Duration (hh:mm:ss)"], values: (fact, _a, fmt) => [fmt.duration(fact.durationMs)] },
  { id: "employeeNo", label: "Employee No.", columns: ["Employee No."], values: (_fact, asset) => [text(asset.employeeNo ?? "")] },
  {
    id: "endLatLong",
    label: "End Lat/Long",
    columns: ["End Lat/Long"],
    values: (fact) => [text(pointOf(fact.endLat, fact.endLng).replace(",", ", "))]
  },
  // Keeps the id "fleetNumber" so column choices saved before the rename still apply.
  { id: "fleetNumber", label: "ISP Serial Number", columns: ["ISP Serial Number"], values: (_fact, asset) => [text(asset.ispSerial ?? "")] },
  {
    id: "fuelConsumption",
    label: "Fuel Consumption Measured",
    columns: ["Fuel Consumption Measured (km/L)"],
    values: (fact) => [fact.fuelUsedL > 0 && fact.distanceKm > 0 ? (fact.distanceKm / fact.fuelUsedL).toFixed(2) : "—"]
  },
  { id: "fuelUsed", label: "Fuel Used", columns: ["Fuel Used (L)"], values: (fact) => [fact.fuelUsedL > 0 ? fact.fuelUsedL.toFixed(2) : "—"] },
  { id: "journeyType", label: "Journey Type (Manual Entry)", columns: ["Journey Type"], values: () => ["Unclassified"] },
  { id: "movements", label: "Number of Movements", columns: ["Number of Movements"], values: () => ["1"] },
  { id: "odometerEnd", label: "Odometer End", columns: ["End Odometer (km)"], values: (fact) => [odo(fact.endOdometerKm)] },
  { id: "odometerStart", label: "Odometer Start", columns: ["Start Odometer (km)"], values: (fact) => [odo(fact.startOdometerKm)] },
  { id: "passenger", label: "Passenger", columns: ["Passenger"], values: () => ["—"] },
  {
    id: "standingTime",
    label: "Standing Time",
    columns: ["Standing Time (hh:mm:ss)"],
    values: (fact, _a, fmt) => [fmt.duration(Math.max(0, fact.durationMs - fact.movingMs))]
  },
  {
    id: "startLatLong",
    label: "Start Lat/Long",
    columns: ["Start Lat/Long"],
    values: (fact) => [text(pointOf(fact.startLat, fact.startLng).replace(",", ", "))]
  },
  { id: "timeZone", label: "Time Zones", columns: ["Time Zone"], values: (fact) => [text(fact.timeZone)] },
  {
    id: "mapUrl",
    label: "URL in Excel Export",
    columns: ["Start Location URL", "End Location URL"],
    values: (fact) => {
      const start = pointOf(fact.startLat, fact.startLng);
      const end = pointOf(fact.endLat, fact.endLng);
      return [start ? googleMapsUrl(start) : "—", end ? googleMapsUrl(end) : "—"];
    }
  }
];

/** Optional columns offered for a layout: trip-level reports only, minus what the layout already shows. */
export const tripExtraColumnsForLayout = (layout: TripLayoutId): TripExtraColumn[] => {
  if (GRAIN[layout] !== "trip") return [];
  const shown = new Set(COLUMNS[layout]);
  return TRIP_EXTRA_COLUMNS.filter((extra) => !extra.columns.every((column) => shown.has(column)));
};

/* ---- Section building ---- */

export type TripLayoutSection = {
  rows: string[][];
  /** Per row: column index -> "lat,lng" of the location named in that cell. */
  points: Array<Record<number, string>>;
  /** Per row (trip grain only): extra column id -> its cell values. */
  extras: Array<Record<string, string[]>>;
  totals?: string[];
  averages?: string[];
};

type Bucket = { key: string; label: string; facts: TripFact[] };

const bucketFacts = (facts: TripFact[], keyOf: (fact: TripFact) => { key: string; label: string }): Bucket[] => {
  const buckets = new Map<string, Bucket>();
  for (const fact of facts) {
    const { key, label } = keyOf(fact);
    const bucket = buckets.get(key) ?? { key, label, facts: [] };
    bucket.facts.push(fact);
    buckets.set(key, bucket);
  }
  return [...buckets.values()].sort((a, b) => a.key.localeCompare(b.key));
};

const pad2 = (value: number) => String(value).padStart(2, "0");
const dayKey = (ms: number) => {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
};
const monthKey = (ms: number) => dayKey(ms).slice(0, 7);
const monthLabel = (ms: number) =>
  new Date(ms).toLocaleDateString("en-GB", { month: "long", year: "numeric" });

const sum = (facts: TripFact[], pick: (fact: TripFact) => number) => facts.reduce((total, fact) => total + pick(fact), 0);
const firstOdo = (facts: TripFact[]) => facts.find((fact) => (fact.startOdometerKm ?? 0) > 0)?.startOdometerKm ?? null;
const lastOdo = (facts: TripFact[]) =>
  [...facts].reverse().find((fact) => (fact.endOdometerKm ?? 0) > 0)?.endOdometerKm ?? null;
const maxSpeedOf = (facts: TripFact[]) => facts.reduce((max, fact) => Math.max(max, fact.maxSpeedKph), 0);
const avgSpeedOf = (facts: TripFact[]) => {
  const movingHours = sum(facts, (fact) => fact.movingMs) / 3_600_000;
  return movingHours > 0 ? sum(facts, (fact) => fact.distanceKm) / movingHours : 0;
};
const standingInTrip = (fact: TripFact) => Math.max(0, fact.durationMs - fact.movingMs);
const daysDriven = (facts: TripFact[]) => new Set(facts.map((fact) => dayKey(fact.startMs))).size;

const summaryRow = (label: string, width: number, cells: Record<number, string>) =>
  Array.from({ length: width }, (_, index) => (index === 0 ? label : cells[index] ?? ""));

/** One asset's table for a layout. Facts must be sorted by start time. */
export const buildTripLayoutSection = (
  layout: TripLayoutId,
  facts: TripFact[],
  asset: TripLayoutAsset,
  fmt: TripLayoutFormat
): TripLayoutSection => {
  const width = COLUMNS[layout].length;
  const section: TripLayoutSection = { rows: [], points: [], extras: [] };
  const count = facts.length;
  const totalKm = sum(facts, (fact) => fact.distanceKm);
  const totalDuration = sum(facts, (fact) => fact.durationMs);
  const totalMoving = sum(facts, (fact) => fact.movingMs);
  const totalStandingInTrip = sum(facts, standingInTrip);
  const addTripRow = (fact: TripFact, row: string[], points: Record<number, string>) => {
    section.rows.push(row);
    section.points.push(points);
    section.extras.push(
      Object.fromEntries(TRIP_EXTRA_COLUMNS.map((extra) => [extra.id, extra.values(fact, asset, fmt)]))
    );
  };
  const start = (fact: TripFact) => pointOf(fact.startLat, fact.startLng);
  const end = (fact: TripFact) => pointOf(fact.endLat, fact.endLng);
  const points = (entries: Array<[number, string]>) =>
    Object.fromEntries(entries.filter(([, point]) => Boolean(point))) as Record<number, string>;

  switch (layout) {
    case "dailyMovement": {
      for (const fact of facts) {
        addTripRow(
          fact,
          [
            fmt.dateOnly(fact.startMs),
            text(fact.driver),
            fmt.timeOnly(fact.startMs),
            text(fact.departedFrom),
            fmt.duration(fact.durationMs),
            km(fact.distanceKm),
            speed(fact.maxSpeedKph),
            fmt.timeOnly(fact.endMs),
            text(fact.arrivedAt),
            fact.nextDepartureMs !== null ? `${fmt.dateOnly(fact.nextDepartureMs)} ${fmt.timeOnly(fact.nextDepartureMs).slice(0, 5)}` : "—",
            fmt.duration(fact.standingAtLocationMs)
          ],
          points([[3, start(fact)], [8, end(fact)]])
        );
      }
      const totalStanding = sum(facts, (fact) => fact.standingAtLocationMs);
      section.totals = summaryRow("Totals", width, { 4: fmt.duration(totalDuration), 5: km(totalKm), 10: fmt.duration(totalStanding) });
      section.averages = summaryRow("Averages", width, {
        4: fmt.duration(count ? totalDuration / count : 0),
        5: km(count ? totalKm / count : 0),
        10: fmt.duration(count ? totalStanding / count : 0)
      });
      break;
    }
    case "mileageDetail": {
      for (const fact of facts) {
        addTripRow(
          fact,
          [
            fmt.dateOnly(fact.startMs),
            text(fact.driver),
            fmt.timeOnly(fact.startMs),
            text(fact.departedFrom),
            odo(fact.startOdometerKm),
            fmt.timeOnly(fact.endMs),
            text(fact.arrivedAt),
            odo(fact.endOdometerKm),
            km(fact.distanceKm)
          ],
          points([[3, start(fact)], [6, end(fact)]])
        );
      }
      section.totals = summaryRow("Totals", width, { 4: odo(firstOdo(facts)), 7: odo(lastOdo(facts)), 8: km(totalKm) });
      break;
    }
    case "tripDetailed": {
      for (const fact of facts) {
        const standing = standingInTrip(fact);
        addTripRow(
          fact,
          [
            fmt.dateOnly(fact.startMs),
            text(fact.driver),
            fmt.dateTime(fact.startMs),
            text(fact.departedFrom),
            fmt.dateTime(fact.endMs),
            text(fact.arrivedAt),
            `${(fact.durationMs > 0 ? (standing / fact.durationMs) * 100 : 0).toFixed(1)}%`,
            fmt.duration(fact.movingMs),
            fmt.duration(standing),
            fmt.duration(fact.durationMs),
            km(fact.distanceKm),
            fact.avgSpeedKph.toFixed(1),
            speed(fact.maxSpeedKph)
          ],
          points([[3, start(fact)], [5, end(fact)]])
        );
      }
      const pct = (standing: number, duration: number) => `${(duration > 0 ? (standing / duration) * 100 : 0).toFixed(1)}%`;
      section.totals = summaryRow("Totals", width, {
        6: pct(totalStandingInTrip, totalDuration),
        7: fmt.duration(totalMoving),
        8: fmt.duration(totalStandingInTrip),
        9: fmt.duration(totalDuration),
        10: km(totalKm),
        11: avgSpeedOf(facts).toFixed(1),
        12: speed(maxSpeedOf(facts))
      });
      section.averages = summaryRow("Averages", width, {
        6: pct(totalStandingInTrip, totalDuration),
        7: fmt.duration(count ? totalMoving / count : 0),
        8: fmt.duration(count ? totalStandingInTrip / count : 0),
        9: fmt.duration(count ? totalDuration / count : 0),
        10: km(count ? totalKm / count : 0),
        11: avgSpeedOf(facts).toFixed(1),
        12: speed(maxSpeedOf(facts))
      });
      break;
    }
    case "tripLocation": {
      for (const fact of facts) {
        addTripRow(
          fact,
          [
            fmt.dateOnly(fact.startMs),
            text(fact.driver),
            text(fact.departedFrom),
            fmt.dateTime(fact.startMs),
            text(fact.arrivedAt),
            fmt.dateTime(fact.endMs),
            fmt.duration(fact.standingAtLocationMs),
            km(fact.distanceKm),
            fmt.duration(fact.durationMs)
          ],
          points([[2, start(fact)], [4, end(fact)]])
        );
      }
      section.totals = summaryRow("Totals", width, {
        6: fmt.duration(sum(facts, (fact) => fact.standingAtLocationMs)),
        7: km(totalKm),
        8: fmt.duration(totalDuration)
      });
      break;
    }
    case "tripLogbook": {
      for (const fact of facts) {
        addTripRow(
          fact,
          [
            fmt.dateOnly(fact.startMs),
            text(fact.driver),
            fmt.timeOnly(fact.startMs),
            odo(fact.startOdometerKm),
            text(fact.departedFrom),
            fmt.timeOnly(fact.endMs),
            odo(fact.endOdometerKm),
            text(fact.arrivedAt),
            km(fact.distanceKm),
            "Unclassified"
          ],
          points([[4, start(fact)], [7, end(fact)]])
        );
      }
      section.totals = summaryRow("Totals", width, { 3: odo(firstOdo(facts)), 6: odo(lastOdo(facts)), 8: km(totalKm) });
      break;
    }
    case "movementOverview":
    case "mileageDaily":
    case "tripDaily": {
      const days = bucketFacts(facts, (fact) => ({ key: dayKey(fact.startMs), label: fmt.dateOnly(fact.startMs) }));
      for (const day of days) {
        const first = day.facts[0];
        const last = day.facts[day.facts.length - 1];
        const dayKm = sum(day.facts, (fact) => fact.distanceKm);
        const moving = sum(day.facts, (fact) => fact.movingMs);
        const standing = sum(day.facts, standingInTrip);
        const duration = sum(day.facts, (fact) => fact.durationMs);
        if (layout === "movementOverview") {
          section.rows.push([
            day.label,
            String(day.facts.length),
            fmt.timeOnly(first.startMs),
            text(first.departedFrom),
            fmt.timeOnly(last.endMs),
            text(last.arrivedAt),
            fmt.duration(moving),
            fmt.duration(standing),
            km(dayKm),
            speed(maxSpeedOf(day.facts))
          ]);
          section.points.push(points([[3, start(first)], [5, end(last)]]));
        } else if (layout === "mileageDaily") {
          section.rows.push([
            day.label,
            String(day.facts.length),
            odo(firstOdo(day.facts)),
            odo(lastOdo(day.facts)),
            km(dayKm),
            fmt.duration(moving)
          ]);
          section.points.push({});
        } else {
          section.rows.push([
            day.label,
            String(day.facts.length),
            fmt.timeOnly(first.startMs),
            fmt.timeOnly(last.endMs),
            fmt.duration(moving),
            fmt.duration(standing),
            fmt.duration(duration),
            km(dayKm),
            avgSpeedOf(day.facts).toFixed(1),
            speed(maxSpeedOf(day.facts))
          ]);
          section.points.push({});
        }
      }
      if (layout === "movementOverview") {
        section.totals = summaryRow("Totals", width, {
          1: String(count),
          6: fmt.duration(totalMoving),
          7: fmt.duration(totalStandingInTrip),
          8: km(totalKm),
          9: speed(maxSpeedOf(facts))
        });
      } else if (layout === "mileageDaily") {
        section.totals = summaryRow("Totals", width, {
          1: String(count),
          2: odo(firstOdo(facts)),
          3: odo(lastOdo(facts)),
          4: km(totalKm),
          5: fmt.duration(totalMoving)
        });
      } else {
        section.totals = summaryRow("Totals", width, {
          1: String(count),
          4: fmt.duration(totalMoving),
          5: fmt.duration(totalStandingInTrip),
          6: fmt.duration(totalDuration),
          7: km(totalKm),
          8: avgSpeedOf(facts).toFixed(1),
          9: speed(maxSpeedOf(facts))
        });
      }
      break;
    }
    case "mileageMonthly":
    case "tripMonthly": {
      const months = bucketFacts(facts, (fact) => ({ key: monthKey(fact.startMs), label: monthLabel(fact.startMs) }));
      for (const month of months) {
        const monthKm = sum(month.facts, (fact) => fact.distanceKm);
        const days = daysDriven(month.facts);
        section.rows.push(
          layout === "mileageMonthly"
            ? [
                month.label,
                String(days),
                String(month.facts.length),
                odo(firstOdo(month.facts)),
                odo(lastOdo(month.facts)),
                km(monthKm),
                km(days ? monthKm / days : 0)
              ]
            : [
                month.label,
                String(days),
                String(month.facts.length),
                fmt.duration(sum(month.facts, (fact) => fact.movingMs)),
                fmt.duration(sum(month.facts, standingInTrip)),
                fmt.duration(sum(month.facts, (fact) => fact.durationMs)),
                km(monthKm),
                avgSpeedOf(month.facts).toFixed(1),
                speed(maxSpeedOf(month.facts))
              ]
        );
        section.points.push({});
      }
      const allDays = daysDriven(facts);
      section.totals =
        layout === "mileageMonthly"
          ? summaryRow("Totals", width, {
              1: String(allDays),
              2: String(count),
              3: odo(firstOdo(facts)),
              4: odo(lastOdo(facts)),
              5: km(totalKm),
              6: km(allDays ? totalKm / allDays : 0)
            })
          : summaryRow("Totals", width, {
              1: String(allDays),
              2: String(count),
              3: fmt.duration(totalMoving),
              4: fmt.duration(totalStandingInTrip),
              5: fmt.duration(totalDuration),
              6: km(totalKm),
              7: avgSpeedOf(facts).toFixed(1),
              8: speed(maxSpeedOf(facts))
            });
      break;
    }
    case "mileageSummary": {
      // One row per asset: the caller puts every asset's row in a single flat table.
      section.rows.push([
        text(asset.assetDescription),
        text(asset.registration),
        text(asset.siteName),
        String(count),
        odo(firstOdo(facts)),
        odo(lastOdo(facts)),
        km(totalKm),
        fmt.duration(totalMoving)
      ]);
      section.points.push({});
      break;
    }
  }
  return section;
};

/* ---- Applying the user's extra columns to a built table ---- */

export type ComposedTable = {
  columns: string[];
  rows: string[][];
  points: Array<Record<number, string>>;
  summary: string[][];
};

export const composeTripTable = (
  baseColumns: string[],
  section: { rows: string[][]; points?: Array<Record<number, string>>; extras?: Array<Record<string, string[]>>; totals?: string[]; averages?: string[] },
  extras: TripExtraColumn[],
  selectedExtraIds: string[]
): ComposedTable => {
  const chosen = extras.filter((extra) => selectedExtraIds.includes(extra.id));
  const extraColumns = chosen.flatMap((extra) => extra.columns);
  // Sections built from a trip layout carry `extras` (even with no trips), so every asset's table
  // gets the same columns.
  const hasExtras = section.extras !== undefined && chosen.length > 0;
  const padding = hasExtras ? extraColumns.map(() => "") : [];
  return {
    columns: hasExtras ? [...baseColumns, ...extraColumns] : [...baseColumns],
    rows: section.rows.map((row, index) =>
      hasExtras
        ? [...row, ...chosen.flatMap((extra) => section.extras?.[index]?.[extra.id] ?? extra.columns.map(() => "—"))]
        : row
    ),
    points: section.rows.map((_, index) => section.points?.[index] ?? {}),
    summary: [section.totals, section.averages]
      .filter((row): row is string[] => Boolean(row))
      .map((row) => [...row, ...padding])
  };
};

/** Column headings whose cells name a place (linked to Google Maps in the preview). */
export const isLocationColumn = (header: string) =>
  /location|departed from|arrived at|address/i.test(header) && !/time at|url|not visited/i.test(header);

/** The Google Maps link for a location cell: exact coordinates when known, else a search by name. */
export const locationCellLink = (header: string, cell: string, point?: string): string => {
  const value = String(cell ?? "").trim();
  if (/^https:\/\/www\.google\.com\/maps\//i.test(value)) return value;
  if (!isLocationColumn(header)) return "";
  if (!value || value === "—" || /^(not visited|unknown|n\/a|totals|averages)$/i.test(value)) return "";
  return googleMapsUrl(point || value);
};
