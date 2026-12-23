import { formatFuelChartTime } from "../utils/traccarFuel";
import type { TemperaturePoint } from "../utils/assetSensors";

const WIDTH = 960;
const HEIGHT = 400;
const LEFT = 78;
const TOP = 14;
const INNER_WIDTH = WIDTH - LEFT - 18;
const INNER_HEIGHT = HEIGHT - TOP - 58;
/** A longer hole than this between readings is left open. */
const GAP_MS = 15 * 60 * 1000;

/** Temperature of one sensor over the period of the fuel report. */
export default function SensorTemperatureChart({
  label,
  points,
  fromMs,
  toMs,
  status,
  error
}: {
  label: string;
  points: TemperaturePoint[];
  fromMs: number;
  toMs: number;
  status: "idle" | "loading" | "ready" | "error";
  error?: string;
}) {
  const values = points.map((point) => point.value);
  const low = values.reduce((a, b) => Math.min(a, b), Infinity);
  const high = values.reduce((a, b) => Math.max(a, b), -Infinity);
  const average = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  const min = values.length ? Math.floor(low - 2) : 0;
  const max = values.length ? Math.ceil(high + 2) : 40;
  const x = (atMs: number) => LEFT + Math.max(0, Math.min(1, (atMs - fromMs) / Math.max(1, toMs - fromMs))) * INNER_WIDTH;
  const y = (value: number) => TOP + INNER_HEIGHT - ((value - min) / (max - min)) * INNER_HEIGHT;
  const path = points
    .map((point, index) => {
      const start = index === 0 || point.atMs - points[index - 1].atMs > GAP_MS;
      return `${start ? "M" : "L"}${x(point.atMs).toFixed(2)} ${y(point.value).toFixed(2)}`;
    })
    .join(" ");
  const steps = [0, 1, 2, 3, 4];
  const shown = (value: number) => (values.length ? `${value.toFixed(1)} °C` : "—");

  return (
    <>
      <div className="fuel-tachograph-kpis fuel-tachograph-kpis--temperature" aria-label={`${label} summary`}>
        {[
          ["Current temperature", shown(values[values.length - 1])],
          ["Lowest", shown(low)],
          ["Highest", shown(high)],
          ["Average", shown(average)]
        ].map(([name, value]) => (
          <div key={name} className="fuel-tachograph-kpi">
            <div className="fuel-tachograph-kpi-value">{value}</div>
            <div className="fuel-tachograph-kpi-label">{name}</div>
          </div>
        ))}
      </div>
      <div className="fuel-tachograph-canvas" aria-live="polite">
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="fuel-tachograph-svg" role="img" aria-label={`${label} temperature graph`}>
          <rect width={WIDTH} height={HEIGHT} fill="#ffffff" />
          {steps.map((step) => {
            const value = min + ((max - min) * step) / 4;
            return (
              <g key={`y-${step}`}>
                <line x1={LEFT} x2={LEFT + INNER_WIDTH} y1={y(value)} y2={y(value)} stroke="#d9dee5" strokeDasharray="3 3" />
                <text x={LEFT - 10} y={y(value) + 4} textAnchor="end" fill="#64748b" fontSize="11">{value.toFixed(1)}</text>
              </g>
            );
          })}
          {steps.map((step) => {
            const atMs = fromMs + ((toMs - fromMs) * step) / 4;
            return (
              <text
                key={`x-${step}`}
                x={x(atMs)}
                y={TOP + INNER_HEIGHT + 20}
                textAnchor={step === 0 ? "start" : step === 4 ? "end" : "middle"}
                fill="#64748b"
                fontSize="10"
              >
                {formatFuelChartTime(atMs)}
              </text>
            );
          })}
          <text x="16" y={TOP + INNER_HEIGHT / 2} transform={`rotate(-90 16 ${TOP + INNER_HEIGHT / 2})`} textAnchor="middle" fill="#64748b" fontSize="12">
            Temperature ( °C )
          </text>
          {path ? <path d={path} fill="none" stroke="#dc2626" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /> : null}
        </svg>
        {status === "loading" ? <div className="fuel-tachograph-hint">Loading temperature data...</div> : null}
        {status === "error" ? <div className="fuel-tachograph-hint">{error || "Unable to load temperature data."}</div> : null}
        {status === "ready" && !points.length ? (
          <div className="fuel-tachograph-hint">{error || "No temperature readings in this period."}</div>
        ) : null}
      </div>
    </>
  );
}
