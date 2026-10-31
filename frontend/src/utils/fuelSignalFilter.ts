/**
 * Fuel signal filter for analogue (IO6 / AIN) and digital tank senders.
 *
 * Raw tracker litres are noisy: slosh, a loose sender ground, a bad mV→litre
 * table, or a parked tilt make the level jump tens of litres within minutes.
 * The filter turns them into a line a driver would believe:
 *   1. Hampel outlier rejection (short spikes, out-of-tank values).
 *   2. Level-shift detection on window medians. A shift is a refill or drain
 *      only if it is large, holds afterwards, and happens while parked.
 *   3. Up-and-back swings (85 → 170 → 85 L inside two hours) cancel out and
 *      are treated as sensor noise, not a refill plus a drain.
 *   4. Between confirmed events, fuel can only go down: a decreasing
 *      isotonic fit, then a zero-lag exponential smoothing, gives the slope.
 */
import type { FuelChangePoint } from "./fuelTrendStabilizer";

export type FuelFilterSample = {
  atMs: number;
  liters: number;
  speedKph?: number | null;
  ignition?: boolean | null;
  /** Not usable (tilted tank, dead sender with ignition off). Plotted from neighbours. */
  exclude?: boolean;
  excludeReason?: string;
  /** Tracker gap before this sample. Smoothing does not cross it. */
  gapBefore?: boolean;
};

export type FuelSampleClass =
  | "ok"
  | "outlier"
  | "swing"
  | "refill"
  | "drain"
  | "shift"
  | "excluded";

export type FuelFilterOptions = {
  capacityL?: number | null;
};

export type FuelFilterResult = {
  /** Filtered litres per input sample (same order as the input). */
  filtered: number[];
  classes: FuelSampleClass[];
  reasons: string[];
  refills: FuelChangePoint[];
  drains: FuelChangePoint[];
  /** Up-and-back swings that were rejected as noise. */
  rejectedSwings: Array<{ atMs: number; peakDeltaL: number; durationMs: number }>;
  /** Large shifts that held but happened while moving (not counted). */
  movingShifts: number;
  outlierCount: number;
  /** Median absolute difference between raw and filtered litres. */
  noiseL: number;
  usedL: number;
  refillMinL: number;
  drainMinL: number;
};

const WINDOW_MS = 10 * 60 * 1000;
const WINDOW_MIN_SAMPLES = 2;
const WINDOW_MAX_SAMPLES = 40;
const HAMPEL_MS = 5 * 60 * 1000;
const HAMPEL_MIN_NEIGHBOURS = 4;
/** Sparse trackers: the minimum neighbours are only taken from this close. */
const HAMPEL_MAX_REACH_MS = 30 * 60 * 1000;
const HOLD_MS = 10 * 60 * 1000;
const HOLD_MIN_SAMPLES = 2;
const HOLD_FRACTION = 0.75;
const SWING_MAX_MS = 3 * 60 * 60 * 1000;
/** An impossible excursion (above the tank, or a dead-flat saturated plateau) may last this long. */
const SWING_IMPLAUSIBLE_MAX_MS = 12 * 60 * 60 * 1000;
/** After ignition on, the sender settles for this long; the level stays held meanwhile. */
export const IGNITION_SETTLE_MS = 5 * 60 * 1000;
const SWING_RETURN_RATIO = 0.4;
const SMOOTH_TAU_MS = 8 * 60 * 1000;
/** Centered median inside a piece; removes leftover excursions shorter than this either side. */
const PIECE_MEDIAN_MS = 30 * 60 * 1000;
const PARKED_KPH = 5;

const median = (values: number[]): number => {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Thresholds that scale with the tank: a 5 L wobble matters on a 60 L tank, not on 600 L. */
export const fuelEventThresholds = (capacityL?: number | null) => {
  const cap = typeof capacityL === "number" && capacityL > 0 ? capacityL : 0;
  return {
    refillMinL: Math.max(8, cap * 0.08),
    drainMinL: Math.max(10, cap * 0.1),
    outlierMinL: Math.max(3, cap * 0.03)
  };
};

/** Decreasing isotonic regression (pool adjacent violators). */
const isotonicDecreasing = (values: number[]): number[] => {
  const blocks: Array<{ sum: number; count: number }> = [];
  for (const value of values) {
    blocks.push({ sum: value, count: 1 });
    while (blocks.length > 1) {
      const last = blocks[blocks.length - 1];
      const prev = blocks[blocks.length - 2];
      if (prev.sum / prev.count >= last.sum / last.count) break;
      prev.sum += last.sum;
      prev.count += last.count;
      blocks.pop();
    }
  }
  const out: number[] = [];
  for (const block of blocks) {
    const mean = block.sum / block.count;
    for (let i = 0; i < block.count; i += 1) out.push(mean);
  }
  return out;
};

/** Forward + backward time-aware EMA, averaged: smooth, no lag, keeps monotone input monotone. */
const smoothZeroLag = (times: number[], values: number[]): number[] => {
  const n = values.length;
  if (n <= 2) return [...values];
  const forward = new Array<number>(n);
  const backward = new Array<number>(n);
  forward[0] = values[0];
  for (let i = 1; i < n; i += 1) {
    const alpha = 1 - Math.exp(-Math.max(0, times[i] - times[i - 1]) / SMOOTH_TAU_MS);
    forward[i] = forward[i - 1] + alpha * (values[i] - forward[i - 1]);
  }
  backward[n - 1] = values[n - 1];
  for (let i = n - 2; i >= 0; i -= 1) {
    const alpha = 1 - Math.exp(-Math.max(0, times[i + 1] - times[i]) / SMOOTH_TAU_MS);
    backward[i] = backward[i + 1] + alpha * (values[i] - backward[i + 1]);
  }
  return values.map((_, i) => (forward[i] + backward[i]) / 2);
};

type Candidate = {
  /** First and last index of the run of window positions that saw the shift. */
  a: number;
  b: number;
  /** First sample on the new level. */
  e: number;
  fromL: number;
  toL: number;
  delta: number;
  parked: boolean;
  swing?: boolean;
};

export const filterFuelSeries = (
  input: FuelFilterSample[],
  options: FuelFilterOptions = {}
): FuelFilterResult => {
  const { refillMinL, drainMinL, outlierMinL } = fuelEventThresholds(options.capacityL);
  const n = input.length;
  const classes: FuelSampleClass[] = new Array(n).fill("ok");
  const reasons: string[] = new Array(n).fill("");
  const empty: FuelFilterResult = {
    filtered: input.map((sample) => sample.liters),
    classes,
    reasons,
    refills: [],
    drains: [],
    rejectedSwings: [],
    movingShifts: 0,
    outlierCount: 0,
    noiseL: 0,
    usedL: 0,
    refillMinL,
    drainMinL
  };
  if (!n) return empty;

  const order = input
    .map((sample, index) => ({ sample, index }))
    .filter(({ sample }) => Number.isFinite(sample.atMs) && Number.isFinite(sample.liters))
    .sort((left, right) => left.sample.atMs - right.sample.atMs);
  const capacity = typeof options.capacityL === "number" && options.capacityL > 0 ? options.capacityL : null;

  // Usable samples (sorted). Excluded ones take the last good level at the end.
  // Ignition off: the level is held until ignition on plus a settle window, so
  // a dead or sloshing sender at key-on never reaches the line.
  const use: Array<{ index: number; atMs: number; raw: number; speed: number; gapBefore: boolean; afterHold: boolean }> = [];
  let pendingGap = false;
  let pendingHold = false;
  let ignitionOff = false;
  let settleUntil = Number.NEGATIVE_INFINITY;
  let lastGood: number | null = null;
  const emptyL = Math.max(2, (capacity ?? 0) * 0.03);
  for (const { sample, index } of order) {
    if (sample.gapBefore) pendingGap = true;
    // Some packets carry no ignition; driving means the key is on.
    const driving = typeof sample.speedKph === "number" && sample.speedKph > PARKED_KPH;
    if (sample.ignition === false && !driving) ignitionOff = true;
    else if ((sample.ignition === true || driving) && ignitionOff) {
      ignitionOff = false;
      settleUntil = sample.atMs + IGNITION_SETTLE_MS;
    }
    const outOfTank = sample.liters < 0 || (capacity != null && sample.liters > capacity * 1.1);
    const dropout = lastGood != null && lastGood >= 15 && sample.liters <= emptyL;
    let reason = "";
    if (outOfTank) reason = `Outside the tank range (0–${capacity != null ? Math.round(capacity) : "?"} L)`;
    else if (sample.exclude) reason = sample.excludeReason || "Not usable";
    else if (ignitionOff) reason = "Ignition off: last level held";
    else if (sample.atMs < settleUntil) reason = `Settling for ${Math.round(IGNITION_SETTLE_MS / 60000)} min after ignition on: last level held`;
    else if (dropout) reason = "Sender reads empty (signal dropout): last level held";
    if (reason) {
      classes[index] = outOfTank || dropout ? "outlier" : "excluded";
      reasons[index] = reason;
      pendingHold = true;
      continue;
    }
    use.push({
      index,
      atMs: sample.atMs,
      raw: sample.liters,
      speed: typeof sample.speedKph === "number" && Number.isFinite(sample.speedKph) ? sample.speedKph : 0,
      gapBefore: pendingGap && use.length > 0,
      afterHold: pendingHold && use.length > 0
    });
    pendingGap = false;
    pendingHold = false;
    lastGood = sample.liters;
  }
  const m = use.length;
  const filteredByIndex = new Array<number>(n).fill(Number.NaN);
  if (!m) {
    return { ...empty, filtered: input.map((sample) => sample.liters), outlierCount: classes.filter((c) => c === "outlier").length };
  }

  const times = use.map((row) => row.atMs);
  const segmentOf = new Array<number>(m);
  for (let i = 0, seg = 0; i < m; i += 1) {
    if (use[i].gapBefore) seg += 1;
    segmentOf[i] = seg;
  }

  // 1. Hampel: replace short spikes by the local median (within one segment).
  const y = use.map((row) => row.raw);
  for (let i = 0; i < m; i += 1) {
    const window: number[] = [];
    let before = 0;
    for (let j = i - 1; j >= 0 && segmentOf[j] === segmentOf[i]; j -= 1) {
      if (times[i] - times[j] > (before >= HAMPEL_MIN_NEIGHBOURS ? HAMPEL_MS : HAMPEL_MAX_REACH_MS)) break;
      if (before >= WINDOW_MAX_SAMPLES) break;
      window.push(use[j].raw);
      before += 1;
    }
    let after = 0;
    for (let j = i + 1; j < m && segmentOf[j] === segmentOf[i]; j += 1) {
      if (times[j] - times[i] > (after >= HAMPEL_MIN_NEIGHBOURS ? HAMPEL_MS : HAMPEL_MAX_REACH_MS)) break;
      if (after >= WINDOW_MAX_SAMPLES) break;
      window.push(use[j].raw);
      after += 1;
    }
    if (window.length < 4 || before === 0 || after === 0) continue;
    window.push(use[i].raw);
    const med = median(window);
    const mad = median(window.map((value) => Math.abs(value - med)));
    const limit = Math.max(3 * 1.4826 * mad, outlierMinL);
    if (Math.abs(use[i].raw - med) > limit) {
      y[i] = med;
      classes[use[i].index] = "outlier";
      reasons[use[i].index] = `Spike of ${(use[i].raw - med).toFixed(1)} L against its neighbours`;
    }
  }

  // 2. Level shifts: median of the window before vs after each position.
  const leftWindow = (i: number): number[] => {
    const out: number[] = [];
    for (let j = i - 1; j >= 0; j -= 1) {
      if (out.length >= WINDOW_MIN_SAMPLES && times[i - 1] - times[j] > WINDOW_MS) break;
      if (out.length >= WINDOW_MAX_SAMPLES) break;
      out.push(y[j]);
    }
    return out;
  };
  const rightWindow = (i: number): number[] => {
    const out: number[] = [];
    for (let j = i; j < m; j += 1) {
      if (out.length >= WINDOW_MIN_SAMPLES && times[j] - times[i] > WINDOW_MS) break;
      if (out.length >= WINDOW_MAX_SAMPLES) break;
      out.push(y[j]);
    }
    return out;
  };
  const minShift = Math.min(refillMinL, drainMinL);
  const shift = new Array<number>(m).fill(0);
  for (let i = 1; i < m; i += 1) {
    const left = leftWindow(i);
    const right = rightWindow(i);
    if (left.length < 1 || right.length < 1) continue;
    shift[i] = median(right) - median(left);
  }

  const candidates: Candidate[] = [];
  for (let i = 1; i < m; i += 1) {
    if (Math.abs(shift[i]) < minShift) continue;
    const sign = Math.sign(shift[i]);
    let b = i;
    while (b + 1 < m && Math.sign(shift[b + 1]) === sign && Math.abs(shift[b + 1]) >= minShift) b += 1;
    const a = i;
    i = b;
    const left = leftWindow(a);
    const right = rightWindow(b);
    if (!left.length || !right.length) continue;
    const fromL = median(left);
    const toL = median(right);
    const delta = toL - fromL;
    const minL = delta > 0 ? refillMinL : drainMinL;
    if (Math.abs(delta) < minL) continue;
    // First sample past the midpoint is where the new level starts.
    let e = a;
    for (let j = Math.max(1, a - 1); j <= Math.min(m - 1, b + 1); j += 1) {
      if ((y[j] - (fromL + delta / 2)) * Math.sign(delta) >= 0) {
        e = j;
        break;
      }
    }
    // Hold: most samples in the hold window after the change stay on the new side.
    let holdCount = 0;
    let holdOk = 0;
    for (let j = e; j < m; j += 1) {
      if (holdCount >= HOLD_MIN_SAMPLES && times[j] - times[e] > HOLD_MS) break;
      holdCount += 1;
      if ((y[j] - (fromL + delta / 2)) * Math.sign(delta) >= 0) holdOk += 1;
    }
    if (holdCount < HOLD_MIN_SAMPLES || holdOk / holdCount < HOLD_FRACTION) continue;
    const around = [use[Math.max(0, e - 1)].speed, use[e].speed];
    // A change across ignition off or a tracker gap happened while the truck stood still.
    const parked = use[e].afterHold || use[e].gapBefore || around.every((speed) => speed <= PARKED_KPH);
    candidates.push({ a, b, e, fromL, toL, delta, parked });
  }

  // 3. Up-and-back swings cancel out: sensor noise, not a refill and a drain.
  // Pair neighbouring opposite shifts, shortest first, like matching brackets,
  // so a noise excursion pairs with its own return and not with a real refill.
  const rejectedSwings: FuelFilterResult["rejectedSwings"] = [];
  const markSwing = (first: Candidate, second: Candidate) => {
    first.swing = true;
    second.swing = true;
    rejectedSwings.push({
      atMs: times[first.e],
      peakDeltaL: round2(first.delta),
      durationMs: times[second.e] - times[first.e]
    });
    // Samples on the excursion are drawn on a straight line between the two sides.
    const start = first.e;
    const end = second.e;
    const anchor = Math.max(0, start - 1);
    const span = Math.max(1, times[end] - times[anchor]);
    for (let j = start; j < end; j += 1) {
      const ratio = (times[j] - times[anchor]) / span;
      y[j] = first.fromL + (second.toL - first.fromL) * ratio;
      classes[use[j].index] = "swing";
      reasons[use[j].index] =
        `Jumped ${first.delta > 0 ? "+" : ""}${first.delta.toFixed(1)} L and came back within ${Math.max(1, Math.round((times[end] - times[start]) / 60000))} min`;
    }
  };
  const implausibleExcursion = (first: Candidate, second: Candidate): boolean => {
    if (capacity != null && Math.max(first.toL, first.fromL) > capacity * 1.05) return true;
    const plateau = y.slice(first.e, second.e);
    if (plateau.length < 5) return false;
    const mid = median(plateau);
    // A sender pinned at one value for the whole excursion is saturated, not real fuel.
    return median(plateau.map((value) => Math.abs(value - mid))) < 0.2;
  };
  for (;;) {
    const live = candidates.filter((c) => !c.swing);
    let best: [Candidate, Candidate] | null = null;
    let bestMs = Number.POSITIVE_INFINITY;
    for (let k = 0; k + 1 < live.length; k += 1) {
      const first = live[k];
      const second = live[k + 1];
      if (Math.sign(first.delta) === Math.sign(second.delta)) continue;
      const durationMs = times[second.e] - times[first.e];
      if (durationMs > SWING_IMPLAUSIBLE_MAX_MS) continue;
      if (durationMs > SWING_MAX_MS && !implausibleExcursion(first, second)) continue;
      const residual = Math.abs(first.delta + second.delta);
      if (residual > SWING_RETURN_RATIO * Math.max(Math.abs(first.delta), Math.abs(second.delta))) continue;
      if (durationMs < bestMs) {
        bestMs = durationMs;
        best = [first, second];
      }
    }
    if (!best) break;
    markSwing(best[0], best[1]);
  }

  // Events that survive: parked refills and drains. Fuel cannot be added or
  // drained while driving, so a moving shift is neither counted nor a break in the line.
  const survivors = candidates.filter((c) => !c.swing);
  const boundaries = survivors.filter((c) => c.parked);
  const movingShifts = survivors.length - boundaries.length;

  // Transition samples sit between the two levels and are interpolated, not smoothed.
  const transition = new Array<boolean>(m).fill(false);
  for (const c of boundaries) {
    const low = Math.min(c.fromL, c.toL) + Math.abs(c.delta) * 0.2;
    const high = Math.max(c.fromL, c.toL) - Math.abs(c.delta) * 0.2;
    for (let j = Math.max(0, c.a - 1); j <= Math.min(m - 1, c.b + 1); j += 1) {
      if (y[j] > low && y[j] < high) transition[j] = true;
    }
  }

  // 4. Smooth each piece between boundaries and tracker gaps.
  const cuts = new Set<number>(boundaries.map((c) => c.e));
  const smooth = new Array<number>(m).fill(Number.NaN);
  let pieceStart = 0;
  const flushPiece = (endExclusive: number) => {
    const idx: number[] = [];
    for (let j = pieceStart; j < endExclusive; j += 1) if (!transition[j]) idx.push(j);
    if (idx.length) {
      // Centered rolling median removes short plateaus and leftover excursions; a steady slope passes through.
      const medianed = idx.map((j, k) => {
        const window = [y[j]];
        for (let l = k - 1, c = 0; l >= 0 && times[j] - times[idx[l]] <= PIECE_MEDIAN_MS && c < WINDOW_MAX_SAMPLES * 2; l -= 1, c += 1) window.push(y[idx[l]]);
        for (let l = k + 1, c = 0; l < idx.length && times[idx[l]] - times[j] <= PIECE_MEDIAN_MS && c < WINDOW_MAX_SAMPLES * 2; l += 1, c += 1) window.push(y[idx[l]]);
        return window.length >= 3 ? median(window) : y[j];
      });
      const fitted = smoothZeroLag(idx.map((j) => times[j]), isotonicDecreasing(medianed));
      idx.forEach((j, k) => { smooth[j] = fitted[k]; });
    }
    pieceStart = endExclusive;
  };
  for (let i = 1; i <= m; i += 1) {
    if (i === m || cuts.has(i) || use[i].gapBefore) flushPiece(i);
  }
  // Interpolate transition samples (and any leftovers) by time.
  for (let i = 0; i < m; i += 1) {
    if (Number.isFinite(smooth[i])) continue;
    let p = i - 1;
    while (p >= 0 && !Number.isFinite(smooth[p])) p -= 1;
    let q = i + 1;
    while (q < m && !Number.isFinite(smooth[q])) q += 1;
    if (p >= 0 && q < m) {
      const ratio = (times[i] - times[p]) / Math.max(1, times[q] - times[p]);
      smooth[i] = smooth[p] + (smooth[q] - smooth[p]) * ratio;
    } else smooth[i] = p >= 0 ? smooth[p] : q < m ? smooth[q] : y[i];
  }

  const refills: FuelChangePoint[] = [];
  const drains: FuelChangePoint[] = [];
  for (const c of survivors) {
    if (c.parked) continue;
    const index = use[c.e].index;
    if (classes[index] === "ok") {
      classes[index] = "shift";
      reasons[index] = `Level jumped ${c.delta > 0 ? "+" : ""}${c.delta.toFixed(1)} L while driving; not counted as a ${c.delta > 0 ? "refill" : "drain"}`;
    }
  }
  for (const c of boundaries) {
    let before = c.e - 1;
    while (before > 0 && transition[before]) before -= 1;
    const fromLevel = smooth[Math.max(0, before)];
    const toLevel = smooth[c.e];
    // The marker follows the step that is actually drawn; a step smoothing shrank away is not an event.
    const rising = toLevel > fromLevel;
    if (Math.abs(toLevel - fromLevel) < (rising ? refillMinL : drainMinL) * 0.5) continue;
    const event: FuelChangePoint = {
      atMs: times[c.e],
      liters: toLevel,
      deltaLiters: round2(toLevel - fromLevel),
      rising,
      fromLevel: round2(fromLevel),
      toLevel: round2(toLevel)
    };
    for (let j = before + 1; j <= c.e; j += 1) {
      classes[use[j].index] = rising ? "refill" : "drain";
      reasons[use[j].index] = rising
        ? `Refill of ${Math.abs(event.deltaLiters).toFixed(1)} L, held for ${Math.round(HOLD_MS / 60000)}+ min while parked`
        : `Drop of ${Math.abs(event.deltaLiters).toFixed(1)} L while parked, held for ${Math.round(HOLD_MS / 60000)}+ min`;
    }
    (rising ? refills : drains).push(event);
  }

  for (let i = 0; i < m; i += 1) filteredByIndex[use[i].index] = round2(smooth[i]);
  // Excluded / out-of-range samples take the neighbouring filtered value.
  const sortedIndices = order.map(({ index }) => index);
  for (let k = 0; k < sortedIndices.length; k += 1) {
    const index = sortedIndices[k];
    if (Number.isFinite(filteredByIndex[index])) continue;
    let p = k - 1;
    while (p >= 0 && !Number.isFinite(filteredByIndex[sortedIndices[p]])) p -= 1;
    let q = k + 1;
    while (q < sortedIndices.length && !Number.isFinite(filteredByIndex[sortedIndices[q]])) q += 1;
    const left = p >= 0 ? filteredByIndex[sortedIndices[p]] : Number.NaN;
    const right = q < sortedIndices.length ? filteredByIndex[sortedIndices[q]] : Number.NaN;
    filteredByIndex[index] = Number.isFinite(left) ? left : Number.isFinite(right) ? right : input[index].liters;
  }
  for (let i = 0; i < n; i += 1) {
    if (!Number.isFinite(filteredByIndex[i])) filteredByIndex[i] = input[i].liters;
  }

  const drainedL = drains.reduce((sum, event) => sum + Math.abs(event.deltaLiters), 0);
  // Used fuel: every fall on the filtered line that was not a counted drain.
  let fell = 0;
  for (let i = 1; i < m; i += 1) {
    const step = smooth[i] - smooth[i - 1];
    if (step < 0) fell -= step;
  }
  const usedL = Math.max(0, fell - drainedL);

  const residuals = use.map((row, i) => Math.abs(row.raw - smooth[i]));
  return {
    filtered: filteredByIndex,
    classes,
    reasons,
    refills,
    drains,
    rejectedSwings,
    movingShifts,
    outlierCount: classes.filter((c) => c === "outlier").length,
    noiseL: round2(median(residuals)),
    usedL: round2(usedL),
    refillMinL,
    drainMinL
  };
};

/* ---------------------------------------------------------------- */
/* Data-quality diagnosis: plain-language reason + suggested fix.    */
/* ---------------------------------------------------------------- */

export type FuelDataIssue = {
  id: "jumpy" | "noisy" | "flat" | "saturated" | "over-capacity" | "sparse" | "no-calibration" | "no-capacity";
  severity: "warning" | "info";
  title: string;
  reason: string;
  fix: string;
  /** One short line: what is wrong and what to do. */
  short: string;
};

export type FuelDiagnosisInput = {
  registration: string;
  samples: FuelFilterSample[];
  result: FuelFilterResult;
  capacityL?: number | null;
  /** Configured fuel input, e.g. "IO6" / "AIN2". */
  analogInput?: string;
  hasCalibration?: boolean;
  /** Km driven in the window, if known. */
  distanceKm?: number;
};

const percentile = (values: number[], p: number): number => {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))];
};

export const diagnoseFuelData = (input: FuelDiagnosisInput): FuelDataIssue[] => {
  const issues: FuelDataIssue[] = [];
  const reg = input.registration || "this asset";
  const inputName = input.analogInput ? input.analogInput : "the analogue fuel input (IO6)";
  const usable = input.samples
    .filter((sample) => Number.isFinite(sample.atMs) && Number.isFinite(sample.liters))
    .sort((a, b) => a.atMs - b.atMs);
  if (usable.length < 3) return issues;
  const capacity = typeof input.capacityL === "number" && input.capacityL > 0 ? input.capacityL : null;
  const liters = usable.map((sample) => sample.liters);
  const { result } = input;

  // Big fast jumps between consecutive readings.
  const bigJump = Math.max(20, (capacity ?? 100) * 0.2);
  const jumps: number[] = [];
  for (let i = 1; i < usable.length; i += 1) {
    const dt = usable[i].atMs - usable[i - 1].atMs;
    const dl = usable[i].liters - usable[i - 1].liters;
    if (dt <= 10 * 60 * 1000 && Math.abs(dl) >= bigJump) jumps.push(Math.abs(dl));
  }
  if (jumps.length >= 3 || result.rejectedSwings.length >= 2) {
    const typical = Math.round(percentile(jumps.length ? jumps : result.rejectedSwings.map((s) => Math.abs(s.peakDeltaL)), 0.5));
    issues.push({
      id: "jumpy",
      severity: "warning",
      short: `Readings jump ±${typical} L in minutes. Check the ${input.analogInput || "IO6"} calibration and sender ground.`,
      title: "Readings jump far faster than fuel can move",
      reason: `Readings jump ±${typical} L within minutes (${Math.max(jumps.length, result.rejectedSwings.length)} times in this window). No engine burns or pump fills that fast, so these were filtered out and not counted as refills or drains.`,
      fix: `Check the ${inputName} calibration table and the sender wiring and ground for ${reg}. A loose ground or a mV range that does not match the sender makes the level jump.`
    });
  }

  if (result.noiseL > Math.max(2, (capacity ?? 100) * 0.03)) {
    issues.push({
      id: "noisy",
      severity: "info",
      short: `Readings wobble ±${result.noiseL.toFixed(1)} L. Increase averaging on ${input.analogInput || "IO6"}.`,
      title: "Sensor is noisy",
      reason: `Raw readings wobble about ±${result.noiseL.toFixed(1)} L around the filtered level.`,
      fix: `Raise the averaging on ${inputName} in the Teltonika Configurator (I/O → analogue input averaging, e.g. 10–20) or fit a damping tube on the sender of ${reg}.`
    });
  }

  const range = Math.max(...liters) - Math.min(...liters);
  const movingSamples = usable.filter((sample) => (sample.speedKph ?? 0) > PARKED_KPH).length;
  if (range < 0.5 && (movingSamples >= 20 || (input.distanceKm ?? 0) >= 30)) {
    issues.push({
      id: "flat",
      severity: "warning",
      short: "Level never changes while driving. Check the sender is wired and the float moves.",
      title: "Fuel level never changes",
      reason: `The reading stayed at ${liters[0].toFixed(1)} L while ${reg} was driving${input.distanceKm ? ` about ${Math.round(input.distanceKm)} km` : ""}.`,
      fix: `The sender may be stuck or not wired. Check that the mV on ${inputName} changes when the tank level changes, and that the float moves freely.`
    });
  }

  const top = Math.max(...liters);
  const atTop = liters.filter((value) => Math.abs(value - top) < 0.05).length / liters.length;
  if (range >= 0.5 && atTop >= 0.3 && (capacity == null || top >= capacity * 0.95)) {
    issues.push({
      id: "saturated",
      severity: "warning",
      short: `Reading stuck at ${top.toFixed(0)} L (top of scale). Extend the calibration table.`,
      title: "Reading is pinned at the top",
      reason: `${Math.round(atTop * 100)}% of readings sit exactly at ${top.toFixed(1)} L, the top of the scale.`,
      fix: `The sender output is above the highest calibration point. Extend the ${inputName} calibration table or raise the mV maximum for ${reg}.`
    });
  }

  if (capacity != null) {
    const p90 = percentile(liters, 0.9);
    if (p90 > capacity * 1.1) {
      issues.push({
        id: "over-capacity",
        severity: "warning",
        short: `Readings reach ${Math.round(p90)} L but the tank is set to ${Math.round(capacity)} L. Fix the tank size or calibration.`,
        title: "Tank size does not fit the readings",
        reason: `Most readings reach ${Math.round(p90)} L but the tank is set to ${Math.round(capacity)} L.`,
        fix: `Correct the tank capacity in the binding for ${reg}, or re-check the calibration scaling on ${inputName}.`
      });
    }
  } else {
    issues.push({
      id: "no-capacity",
      severity: "info",
      short: "Tank size not set. Add it to the device binding.",
      title: "Tank size is not set",
      reason: "Without a tank size, refill and drain thresholds fall back to fixed 8 L / 10 L limits.",
      fix: `Set the tank capacity in the device binding for ${reg}.`
    });
  }

  const intervals: number[] = [];
  for (let i = 1; i < usable.length; i += 1) {
    const dt = usable[i].atMs - usable[i - 1].atMs;
    if (dt > 0 && dt < 60 * 60 * 1000) intervals.push(dt);
  }
  const typicalInterval = median(intervals);
  if (Number.isFinite(typicalInterval) && typicalInterval > 5 * 60 * 1000) {
    issues.push({
      id: "sparse",
      severity: "info",
      short: `Reports only every ~${Math.round(typicalInterval / 60000)} min. Shorten the tracker send interval.`,
      title: "Device reports too rarely",
      reason: `${reg} sends a reading only every ~${Math.round(typicalInterval / 60000)} min, so short refills and drains can be missed.`,
      fix: `Lower the data acquisition period (Teltonika: Data Acquisition → On Stop / Moving, e.g. 60 s) and add an "on change" event on ${inputName}.`
    });
  }

  if (input.hasCalibration === false) {
    issues.push({
      id: "no-calibration",
      severity: "info",
      short: "No calibration table. Do a fill test and enter mV to litres points.",
      title: "No calibration table",
      reason: "Litres are worked out from a straight mV range, which is wrong for most tank shapes.",
      fix: `Run a fill test on ${reg} and enter the mV → litres points as the ${inputName} calibration table.`
    });
  }

  return issues;
};
