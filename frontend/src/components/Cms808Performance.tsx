import { useCallback, useEffect, useRef, useState } from "react";
import { getAssetsFromApi, getCmsv6PlatformVehicles, type Cmsv6Vehicle } from "../utils/api";
import {
  cms808DisplayTime,
  cms808GpsTime,
  cms808MatchesAsset,
  cms808OnlineLabel,
  cmsv6VehicleFromStandaloneAsset,
  isCmsv6StandaloneAsset,
  loadCms808AlarmsPaged,
  loadCms808Mileage,
  loadCms808MileageDetail,
  loadCms808Position,
  loadCms808VehiclesForActiveHierarchy,
  mapCms808MileageRowsToTimelineTrips
} from "../utils/cms808";
import {
  cms808MileageTotal,
  cms808PerformanceRange,
  cms808TopAlarms,
  type Cms808MileageTotal,
  type Cms808PerformanceRangeKey
} from "../utils/cms808Performance";
import { allMappedCmsv6ArmTypes } from "../utils/cmsv6AlarmTypes";
import { siteScopesMatch } from "../utils/scopeIsolation";

const RANGES: Array<{ key: Cms808PerformanceRangeKey; label: string }> = [
  { key: "today", label: "Today" },
  { key: "7d", label: "7 days" },
  { key: "30d", label: "30 days" }
];

type AssetRow = Record<string, unknown>;

type CameraPerformance = {
  mileage: Cms808MileageTotal;
  trips: number;
  drivingHours: number;
  alarms: number;
  topAlarms: Array<{ type: string; count: number }>;
  online: "online" | "offline";
  lastFix: string;
  errors: string[];
};

type CameraEntry = {
  key: string;
  asset: AssetRow;
  vehicle: Cmsv6Vehicle | null;
  perf?: CameraPerformance;
};

const text = (value: unknown) => String(value ?? "").trim();

const assetLabel = (asset: AssetRow) =>
  text(asset.registration) || text(asset.assetDescription) || text(asset.fleetNumber) || text(asset.id);

const errorText = (error: unknown) => text((error as { message?: unknown })?.message) || text(error) || "request failed";

async function loadCameraPerformance(vehicle: Cmsv6Vehicle, range: Cms808PerformanceRangeKey): Promise<CameraPerformance> {
  const { from, to } = cms808PerformanceRange(range);
  const device = text(vehicle.devIdno || vehicle.deviceId);
  const plate = text(vehicle.vehiIdno || vehicle.vehicleId);
  const errors: string[] = [];
  const guard = async <T,>(label: string, run: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      errors.push(`${label}: ${errorText(error)}`);
      return fallback;
    }
  };

  const [summary, detail, alarms, position] = await Promise.all([
    guard("mileage", () => loadCms808Mileage(plate, from, to, device), []),
    guard("trips", () => loadCms808MileageDetail(plate, from, to, device), []),
    guard("alarms", () => loadCms808AlarmsPaged(device, from, to, allMappedCmsv6ArmTypes().join(",")), [] as AssetRow[]),
    guard("position", () => loadCms808Position(vehicle), null as AssetRow | null)
  ]);

  const trips = mapCms808MileageRowsToTimelineTrips(detail);
  return {
    mileage: cms808MileageTotal(summary, detail),
    trips: trips.length,
    drivingHours: trips.reduce((sum, trip) => sum + trip.durationMs, 0) / 3_600_000,
    alarms: alarms.length,
    topAlarms: cms808TopAlarms(alarms),
    online: cms808OnlineLabel(position),
    lastFix: cms808GpsTime(position),
    errors
  };
}

/** Off the ZA server: mileage, trips, alarms and online status for the site's standalone cameras. */
export default function Cms808Performance({ site }: { site: string }) {
  const [range, setRange] = useState<Cms808PerformanceRangeKey>("7d");
  const [entries, setEntries] = useState<CameraEntry[]>([]);
  const [notLinked, setNotLinked] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const runId = useRef(0);

  const load = useCallback(
    async (key: Cms808PerformanceRangeKey) => {
      const run = ++runId.current;
      setBusy(true);
      setEntries([]);
      setNotLinked([]);
      setStatus("Loading the site's cameras…");
      try {
        const [assets, vehicles, platform] = await Promise.all([
          getAssetsFromApi<AssetRow>().catch(() => [] as AssetRow[]),
          loadCms808VehiclesForActiveHierarchy().catch(() => [] as Cmsv6Vehicle[]),
          // Needs asset edit rights on the site; without them the list is simply not shown.
          getCmsv6PlatformVehicles().catch(() => null)
        ]);
        if (run !== runId.current) return;
        const cameras = assets.filter((asset) => isCmsv6StandaloneAsset(asset) && siteScopesMatch(text(asset.site), site));
        const base: CameraEntry[] = cameras.map((asset) => ({
          key: text(asset.id) || assetLabel(asset),
          asset,
          vehicle: vehicles.find((vehicle) => cms808MatchesAsset(vehicle, asset)) ?? cmsv6VehicleFromStandaloneAsset(asset)
        }));
        setEntries(base);
        setNotLinked(
          (platform?.vehicles ?? [])
            .filter((vehicle) => vehicle.link === "free")
            .map((vehicle) => text(vehicle.devIdno))
            .filter(Boolean)
        );
        if (!base.length) {
          setStatus(`${site || "This site"} has no standalone cameras yet.`);
          return;
        }
        setStatus(`Loading performance for ${base.length} camera${base.length === 1 ? "" : "s"}…`);
        // One camera at a time so the report calls don't pile up on the platform.
        for (const entry of base) {
          if (!entry.vehicle) continue;
          const perf = await loadCameraPerformance(entry.vehicle, key);
          if (run !== runId.current) return;
          setEntries((current) => current.map((row) => (row.key === entry.key ? { ...row, perf } : row)));
        }
        setStatus("");
      } catch (error) {
        if (run === runId.current) setStatus(`Could not load CMSV6 performance: ${errorText(error)}`);
      } finally {
        if (run === runId.current) setBusy(false);
      }
    },
    [site]
  );

  useEffect(() => {
    void load(range);
  }, [load, range]);

  return (
    <div className="cms808-performance">
      <h3>Camera performance</h3>
      <div className="cms808-actions">
        {RANGES.map((option) => (
          <button
            key={option.key}
            type="button"
            className={`remote-access-action${range === option.key ? " active" : ""}`}
            aria-pressed={range === option.key}
            onClick={() => setRange(option.key)}
          >
            {option.label}
          </button>
        ))}
        <button type="button" className="remote-access-action" disabled={busy} onClick={() => void load(range)}>
          Refresh
        </button>
      </div>
      {status ? <div className={`cms808-status${busy ? " busy" : ""}`}>{status}</div> : null}
      {notLinked.length ? (
        <div className="cms808-status" style={{ background: "rgba(234, 179, 8, 0.14)", color: "#fef08a" }}>
          Not linked to an asset yet: {notLinked.join(", ")}. Use "Map CMSV6 vehicles to this site" on Device Settings.
        </div>
      ) : null}
      <div className="cms808-grid">
        {entries.map((entry) => {
          const device = text(entry.vehicle?.devIdno || entry.vehicle?.deviceId);
          const perf = entry.perf;
          return (
            <div key={entry.key} className="cms808-card">
              <h4 style={{ margin: "0 0 4px" }}>{assetLabel(entry.asset)}</h4>
              <div style={{ fontSize: 12, opacity: 0.75, marginBottom: 10 }}>Device {device || "not set"}</div>
              {!entry.vehicle ? (
                <div className="cms808-status" style={{ background: "rgba(234, 179, 8, 0.14)", color: "#fef08a" }}>
                  Set the Camera serial on this asset to its CMSV6 device number.
                </div>
              ) : !perf ? (
                <div className="cms808-status busy">Loading…</div>
              ) : (
                <div className="cms808-kv">
                  <div>
                    <strong>Mileage &amp; trips</strong>
                    <div>
                      {perf.mileage.km == null ? "No mileage data" : `${perf.mileage.km.toFixed(1)} km`}
                      {perf.mileage.source === "trips" ? " (sum of trips)" : ""}
                    </div>
                    <div>
                      {perf.trips} trip{perf.trips === 1 ? "" : "s"} · {perf.drivingHours.toFixed(1)} h driving
                    </div>
                  </div>
                  <div>
                    <strong>Alarms / driver behaviour</strong>
                    <div>
                      {perf.alarms} alarm{perf.alarms === 1 ? "" : "s"}
                    </div>
                    {perf.topAlarms.map((alarm) => (
                      <div key={alarm.type} style={{ fontSize: 12, opacity: 0.85 }}>
                        {alarm.type}: {alarm.count}
                      </div>
                    ))}
                  </div>
                  <div>
                    <strong>Online status</strong>
                    <div style={{ color: perf.online === "online" ? "#86efac" : "#fca5a5" }}>
                      {perf.online === "online" ? "Online" : "Offline"}
                    </div>
                    <div style={{ fontSize: 12, opacity: 0.85 }}>
                      Last GPS fix: {perf.lastFix ? cms808DisplayTime(perf.lastFix, entry.asset.site) : "none"}
                    </div>
                  </div>
                  {perf.errors.length ? <div style={{ fontSize: 12, color: "#fca5a5" }}>{perf.errors.join(" · ")}</div> : null}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
