/**
 * Fast exponential growth detector (spec §5.2, ADR 0005). Pure: costs in, verdict out.
 *
 * growthFactor = max(last24h, 4 * last6h) / max(median, baselineFloor)
 * robustZ      = (last24h - median) / (1.4826 * MAD), MAD floored at 5 % of max(median, baselineFloor)
 * doubling     = 6 * ln 2 / ln(last6h / prev6h), only when prev6h \> 0 and last6h \> prev6h
 */

/** @public */
export interface GrowthConfig {
  /** Number of most recent complete days used as the baseline. */
  baselineDays: number;
  /** Below this many daily points, the severity is capped at INFO (insufficient history). */
  minBaselineDays: number;
  /** Ignore projects whose last 24 h net cost is below this. */
  minCost24h: number;
  criticalMinCost24h: number;
  criticalGrowthFactor: number;
  warningGrowthFactor: number;
  infoGrowthFactor: number;
  minRobustZ: number;
  criticalDoublingHours: number;
  /** Floor of the baseline median, in currency units (ADR 0005). */
  baselineFloor: number;
}

/** @public */
export type GrowthSeverity = 'NONE' | 'INFO' | 'WARNING' | 'CRITICAL';

/** @public */
export interface GrowthInput {
  /** Daily net costs, oldest first, complete days only (the latest partial day excluded by the caller). */
  dailyNetCosts: number[];
  last24h: number;
  last6h: number;
  /** Net cost of the 6 hours before the last 6 hours. */
  prev6h: number;
  config: GrowthConfig;
}

/** @public */
export interface GrowthResult {
  severity: GrowthSeverity;
  reason:
    | 'below_min_cost'
    | 'insufficient_history'
    | 'growth_and_z'
    | 'doubling_time'
    | 'growth'
    | 'normal';
  growthFactor: number;
  robustZ: number;
  doublingTimeHours: number | null;
  baselineMedian: number;
  baselineMad: number;
  historyDays: number;
}

/** MAD to standard deviation, for normally distributed data. */
const MAD_SCALE = 1.4826;
const MAD_FLOOR_SHARE = 0.05;
const RANK: Record<GrowthSeverity, number> = {
  NONE: 0,
  INFO: 1,
  WARNING: 2,
  CRITICAL: 3,
};

/** @public */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error('median of an empty series');
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** @public */
export function medianAbsoluteDeviation(values: readonly number[]): number {
  const m = median(values);
  return median(values.map(v => Math.abs(v - m)));
}

/** Hours for the cost rate to double, or null when not growing. @public */
export function doublingTimeHours(
  last6h: number,
  prev6h: number,
): number | null {
  if (!(prev6h > 0) || !(last6h > prev6h)) return null;
  return (6 * Math.LN2) / Math.log(last6h / prev6h);
}

/** @public */
export function detectGrowth(input: GrowthInput): GrowthResult {
  const { config } = input;
  for (const v of [
    input.last24h,
    input.last6h,
    input.prev6h,
    ...input.dailyNetCosts,
  ]) {
    if (!Number.isFinite(v)) throw new Error('invalid_cost');
  }
  const window = input.dailyNetCosts.slice(-config.baselineDays);
  const historyDays = window.length;
  const baselineMedian = historyDays > 0 ? median(window) : 0;
  const reference = Math.max(baselineMedian, config.baselineFloor);
  const rawMad = historyDays > 0 ? medianAbsoluteDeviation(window) : 0;
  const baselineMad = Math.max(rawMad, MAD_FLOOR_SHARE * reference);

  const growthFactor = Math.max(input.last24h, 4 * input.last6h) / reference;
  const robustZ = (input.last24h - baselineMedian) / (MAD_SCALE * baselineMad);
  const doubling = doublingTimeHours(input.last6h, input.prev6h);
  const base = {
    growthFactor,
    robustZ,
    doublingTimeHours: doubling,
    baselineMedian,
    baselineMad,
    historyDays,
  };

  if (input.last24h < config.minCost24h) {
    return { ...base, severity: 'NONE', reason: 'below_min_cost' };
  }

  const zHigh = robustZ >= config.minRobustZ;
  let severity: GrowthSeverity = 'NONE';
  let reason: GrowthResult['reason'] = 'normal';
  const criticalCost = input.last24h >= config.criticalMinCost24h;
  if (criticalCost && growthFactor >= config.criticalGrowthFactor && zHigh) {
    severity = 'CRITICAL';
    reason = 'growth_and_z';
  } else if (
    criticalCost &&
    doubling !== null &&
    doubling <= config.criticalDoublingHours &&
    growthFactor >= config.warningGrowthFactor
  ) {
    severity = 'CRITICAL';
    reason = 'doubling_time';
  } else if (growthFactor >= config.warningGrowthFactor && zHigh) {
    severity = 'WARNING';
    reason = 'growth_and_z';
  } else if (growthFactor >= config.infoGrowthFactor) {
    severity = 'INFO';
    reason = 'growth';
  }

  if (historyDays < config.minBaselineDays && RANK[severity] > RANK.INFO) {
    return { ...base, severity: 'INFO', reason: 'insufficient_history' };
  }
  if (historyDays < config.minBaselineDays && severity === 'INFO') {
    return { ...base, severity, reason: 'insufficient_history' };
  }
  return { ...base, severity, reason };
}
