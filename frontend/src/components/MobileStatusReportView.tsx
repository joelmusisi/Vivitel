import { Fragment, useEffect, useMemo, useState } from "react";
import { CircleMarker, MapContainer, TileLayer, Tooltip, useMap } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import "./MobileStatusReportView.css";
import ViviLogo from "./ViviLogo";
import {
  MOBILE_STATUS_META,
  MOBILE_STATUS_ORDER,
  mobileStatusSlices,
  type MobileStatusKey,
  type MobileStatusReport,
  type MobileStatusVehicle
} from "../utils/mobileStatusReport";

type Props = {
  report: MobileStatusReport;
  title: string;
  hierarchyPath: string;
  createdBy: string;
  formatTime: (value: string, site: string) => string;
};

type Placed = MobileStatusVehicle & { lat: number; lng: number };

const SIZE = 220;
const R = SIZE / 2 - 4;
const C = SIZE / 2;

const at = (turn: number, radius: number) => {
  const angle = turn * 2 * Math.PI - Math.PI / 2;
  return [C + radius * Math.cos(angle), C + radius * Math.sin(angle)] as const;
};

const slicePath = (from: number, to: number) => {
  const [x1, y1] = at(from, R);
  const [x2, y2] = at(to, R);
  return `M ${C} ${C} L ${x1} ${y1} A ${R} ${R} 0 ${to - from > 0.5 ? 1 : 0} 1 ${x2} ${y2} Z`;
};

function FitVehicles({ vehicles }: { vehicles: Placed[] }) {
  const map = useMap();
  useEffect(() => {
    // The report opens in a dialog, so the map must measure itself after the dialog has its size.
    const timer = window.setTimeout(() => {
      map.invalidateSize();
      if (vehicles.length) {
        map.fitBounds(vehicles.map((v) => [v.lat, v.lng] as [number, number]), { padding: [45, 45], maxZoom: 14 });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [map, vehicles]);
  return null;
}

export default function MobileStatusReportView({ report, title, hierarchyPath, createdBy, formatTime }: Props) {
  const [open, setOpen] = useState<MobileStatusKey[]>([]);
  const [focus, setFocus] = useState<MobileStatusKey | null>(null);
  const slices = useMemo(() => mobileStatusSlices(report.counts), [report]);
  const placed = useMemo(
    () => report.vehicles.filter((v): v is Placed => v.lat != null && v.lng != null),
    [report]
  );
  const toggle = (key: MobileStatusKey) =>
    setOpen((current) => (current.includes(key) ? current.filter((item) => item !== key) : [...current, key]));
  const dim = (key: MobileStatusKey) => focus !== null && focus !== key;

  return (
    <div className="mobile-status">
      <header className="mobile-status__head">
        <div>
          <h3>{title}</h3>
          <p>{hierarchyPath}</p>
        </div>
        <ViviLogo variant="light" className="movement-preview-logo-image" />
      </header>

      {report.liveMissing && (
        <p className="mobile-status__warning" role="status">
          Live positions did not load, so this shows the last saved positions. Run the report again to refresh it.
        </p>
      )}

      {report.total === 0 ? (
        <p className="mobile-status__empty">No vehicles in this selection.</p>
      ) : (
        <div className="mobile-status__body">
          <section>
            <h4>Status</h4>
            <svg
              viewBox={`0 0 ${SIZE} ${SIZE}`}
              className="mobile-status__pie"
              role="img"
              aria-label={slices.map((s) => `${MOBILE_STATUS_META[s.key].label} ${s.count}`).join(", ")}
            >
              {slices.map((slice) => {
                const { label, color } = MOBILE_STATUS_META[slice.key];
                const shared = {
                  fill: color,
                  stroke: "#fff",
                  strokeWidth: 2,
                  opacity: dim(slice.key) ? 0.3 : 1,
                  onMouseEnter: () => setFocus(slice.key),
                  onMouseLeave: () => setFocus(null),
                  onClick: () => toggle(slice.key)
                };
                const tip = <title>{`${label}: ${slice.count} (${Math.round((slice.to - slice.from) * 100)}%)`}</title>;
                return slices.length === 1 ? (
                  <circle key={slice.key} cx={C} cy={C} r={R} {...shared}>{tip}</circle>
                ) : (
                  <path key={slice.key} d={slicePath(slice.from, slice.to)} {...shared}>{tip}</path>
                );
              })}
              {slices.map((slice) => {
                // Too thin a slice has no room; its count is in the table below.
                if (slice.to - slice.from < 0.05) return null;
                const [x, y] = slices.length === 1 ? [C, C] : at((slice.from + slice.to) / 2, R * 0.65);
                return (
                  <text key={slice.key} x={x} y={y} className="mobile-status__count">{slice.count}</text>
                );
              })}
            </svg>

            <table className="mobile-status__legend">
              <tbody>
                {MOBILE_STATUS_ORDER.filter((key) => key !== "noPosition" || report.counts.noPosition > 0).map((key) => {
                  const { label, color } = MOBILE_STATUS_META[key];
                  const count = report.counts[key];
                  const isOpen = open.includes(key) && count > 0;
                  return (
                    <Fragment key={key}>
                      <tr onMouseEnter={() => setFocus(key)} onMouseLeave={() => setFocus(null)}>
                        <td><span className="mobile-status__swatch" style={{ background: color }} /></td>
                        <td>
                          <button type="button" aria-expanded={isOpen} disabled={count === 0} onClick={() => toggle(key)}>
                            <span aria-hidden="true">{isOpen ? "−" : "+"}</span> {label}
                          </button>
                        </td>
                        <td className="mobile-status__num">{count}</td>
                      </tr>
                      {isOpen && report.vehicles.filter((v) => v.status === key).map((vehicle) => (
                        <tr key={`${vehicle.imei}|${vehicle.name}`} className="mobile-status__vehicle">
                          <td />
                          <td>
                            {vehicle.name}
                            <small>{formatTime(vehicle.lastFix, vehicle.site) || "Never reported"}</small>
                          </td>
                          <td className="mobile-status__num">
                            {vehicle.status !== "noPosition" && vehicle.speedKph != null ? `${Math.round(vehicle.speedKph)} km/h` : "—"}
                          </td>
                        </tr>
                      ))}
                    </Fragment>
                  );
                })}
                <tr className="mobile-status__total">
                  <td />
                  <td>Total</td>
                  <td className="mobile-status__num">{report.total}</td>
                </tr>
              </tbody>
            </table>
          </section>

          <section className="mobile-status__map">
            {placed.length === 0 ? (
              <p className="mobile-status__empty">No vehicle has a position to show on the map.</p>
            ) : (
              <MapContainer center={[placed[0].lat, placed[0].lng]} zoom={7} scrollWheelZoom={false}>
                <TileLayer url="https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}" subdomains="0123" attribution="&copy; Google Maps" />
                <FitVehicles vehicles={placed} />
                {placed.map((vehicle) => (
                  <CircleMarker
                    key={`${vehicle.imei}|${vehicle.name}`}
                    center={[vehicle.lat, vehicle.lng]}
                    radius={7}
                    pathOptions={{
                      color: "#fff",
                      weight: 2,
                      fillColor: MOBILE_STATUS_META[vehicle.status].color,
                      fillOpacity: dim(vehicle.status) ? 0.25 : 1
                    }}
                  >
                    <Tooltip permanent direction="right" offset={[7, 0]} className="mobile-status__label">{vehicle.name}</Tooltip>
                  </CircleMarker>
                ))}
              </MapContainer>
            )}
          </section>
        </div>
      )}

      <footer className="mobile-status__foot">
        Created {formatTime(report.generatedAt, report.vehicles[0]?.site ?? "")}
        {createdBy ? ` by ${createdBy}` : ""}
      </footer>
    </div>
  );
}
