import { type CSSProperties } from "react";
import {
  buildBreakdown,
  computeAxis,
  computeTrendGeometry,
  pickTickIndexes,
  RING_OTHER_COLOUR,
  type ChartPoint
} from "../utils/vtDashboardCharts";

const EMPTY_GRID_LINES = [0, 25, 50, 75, 100];

type TrendChartProps = {
  points: ChartPoint[];
  chartStyle: "line" | "bar";
  tone: "green" | "blue";
  /** Singular and plural names of what is counted, for the tooltip. */
  unit: [string, string];
  emptyMessage: string;
  label: string;
};

export function TrendChart({ points, chartStyle, tone, unit, emptyMessage, label }: TrendChartProps) {
  const values = points.map((point) => point.value);
  const hasData = values.some((value) => value > 0);
  const axis = computeAxis(values);
  const geometry = computeTrendGeometry(values, axis.top);
  const labelled = pickTickIndexes(points.length, 8);
  const slot = points.length ? 100 / points.length : 100;
  const yFor = (value: number) => 100 - (value / axis.top) * 100;
  const gridLines = hasData ? axis.ticks.map(yFor) : EMPTY_GRID_LINES;

  return (
    <div className={`vt-trend vt-trend-${tone}`} role="img" aria-label={hasData ? label : `${label}: ${emptyMessage}`}>
      <div className="vt-trend-yaxis" aria-hidden="true">
        {hasData && axis.ticks.map((tick) => <span key={tick} style={{ top: `${yFor(tick)}%` }}>{tick}</span>)}
      </div>
      <div className="vt-trend-plot">
        {gridLines.map((y) => <div key={y} className="vt-trend-gridline" style={{ top: `${y}%` }} />)}
        {hasData && chartStyle === "line" && (
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path className="vt-trend-area" d={geometry.area} />
            <path className="vt-trend-line" d={geometry.line} />
          </svg>
        )}
        {hasData &&
          points.map((point, index) => (
            <div key={`${point.label}-${index}`} className="vt-trend-col" style={{ left: `${index * slot}%`, width: `${slot}%` }}>
              {chartStyle === "bar" ? (
                point.value > 0 && <span className="vt-trend-bar" style={{ height: `${Math.max(100 - yFor(point.value), 2)}%` }} />
              ) : (
                <span className="vt-trend-dot" style={{ top: `${yFor(point.value)}%` }} />
              )}
              <span className={`vt-trend-tip${index < points.length / 2 ? " is-start" : " is-end"}`}>
                {point.label}: <b>{point.value.toLocaleString()}</b> {point.value === 1 ? unit[0] : unit[1]}
              </span>
            </div>
          ))}
        {!hasData && <div className="vt-trend-empty">{emptyMessage}</div>}
      </div>
      <div className="vt-trend-xaxis" aria-hidden="true">
        {labelled.map((index) => (
          <span key={index} style={{ left: `${(index + 0.5) * slot}%` }}>{points[index].label}</span>
        ))}
      </div>
    </div>
  );
}

type RankedBarsProps = {
  items: ChartPoint[];
  tone: "blue" | "violet";
  format?: (value: number) => string;
};

/** One row per device, longest first, so full device numbers and values stay readable. */
export function RankedBars({ items, tone, format = (value) => value.toLocaleString() }: RankedBarsProps) {
  const max = Math.max(1, ...items.map((item) => item.value));
  return (
    <ol className={`vt-ranked vt-ranked-${tone}`}>
      {items.map((item) => (
        <li key={item.label} className="vt-ranked-row">
          <span className="vt-ranked-label" title={item.label}>{item.label}</span>
          <span className="vt-ranked-track">
            <span className="vt-ranked-fill" style={{ width: `${Math.max((item.value / max) * 100, 3)}%` }} />
          </span>
          <span className="vt-ranked-value">{format(item.value)}</span>
        </li>
      ))}
    </ol>
  );
}

type BreakdownRingProps = {
  items: ChartPoint[];
  topN: number;
  caption: string;
};

export function BreakdownRing({ items, topN, caption }: BreakdownRingProps) {
  const breakdown = buildBreakdown(items, topN);
  return (
    <div className="vt-breakdown">
      <div className="vt-ring" style={{ "--ring": breakdown.gradient } as CSSProperties}>
        <div className="vt-ring-centre">
          <b>{breakdown.total.toLocaleString()}</b>
          <span>{caption}</span>
        </div>
      </div>
      <ul className="vt-legend">
        {breakdown.rows.map((row) => (
          <li key={row.label}>
            <i style={{ background: row.colour }} aria-hidden="true" />
            <span className="vt-legend-label" title={row.label}>{row.label}</span>
            <span className="vt-legend-value">{row.value.toLocaleString()}</span>
            <span className="vt-legend-pct">{row.pct}%</span>
          </li>
        ))}
        {breakdown.otherValue > 0 && (
          <li>
            <i style={{ background: RING_OTHER_COLOUR }} aria-hidden="true" />
            <span className="vt-legend-label">Other</span>
            <span className="vt-legend-value">{breakdown.otherValue.toLocaleString()}</span>
            <span className="vt-legend-pct">{Math.round((breakdown.otherValue / breakdown.total) * 100)}%</span>
          </li>
        )}
      </ul>
    </div>
  );
}
