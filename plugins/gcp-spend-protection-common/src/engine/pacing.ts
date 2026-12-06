/**
 * Pacing engine (spec §5.1, ADR 0005): compares month-to-date net spend with the elapsed share of the calendar
 * month, in UTC. Pure: the clock is an argument, no I/O.
 */

/** @public */
export type PacingMode = 'proportional' | 'weekly';

/** @public */
export interface PacingConfig {
  enabled: boolean;
  mode: PacingMode;
  /** Proportional rule: alert when spendRatio \> elapsedRatio * multiplier. */
  multiplier: number;
  /** Weekly rule: alert when spendRatio \> weekOfMonth * maxWeeklySharePct / 100. */
  maxWeeklySharePct: number;
  /** No alert while month-to-date net cost is below this floor (inclusive floor: at the floor, rules apply). */
  minCostFloor: number;
}

/** Pacing indicator shown in the UI (spec §4.1). @public */
export type PacingIndicator = 'ON_TRACK' | 'AHEAD' | 'WARNING' | 'CRITICAL';

/** @public */
export interface MonthProgress {
  /** `YYYY-MM` of the UTC calendar month. */
  periodKey: string;
  daysInMonth: number;
  /** elapsedHoursInMonth / totalHoursInMonth, in [0, 1). */
  elapsedRatio: number;
  /** 1 for days 1–7, 2 for days 8–14, … 5 for days 29–31. */
  weekOfMonth: number;
}

const HOUR_MS = 3_600_000;

/** Position of `now` in its UTC calendar month. @public */
export function monthProgress(now: Date): MonthProgress {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const start = Date.UTC(year, month, 1);
  const end = Date.UTC(year, month + 1, 1);
  const daysInMonth = Math.round((end - start) / (24 * HOUR_MS));
  const elapsedMs = now.getTime() - start;
  const elapsedRatio = elapsedMs / (end - start);
  const dayOfMonth = now.getUTCDate();
  return {
    periodKey: `${year}-${String(month + 1).padStart(2, '0')}`,
    daysInMonth,
    elapsedRatio,
    weekOfMonth: Math.ceil(dayOfMonth / 7),
  };
}

/** @public */
export interface PacingInput {
  now: Date;
  monthToDateNetCost: number;
  monthlyThreshold: number;
  config: PacingConfig;
}

/** @public */
export type PacingResult =
  | {
      ok: true;
      periodKey: string;
      alert: boolean;
      indicator: PacingIndicator;
      rule: PacingMode;
      spendRatio: number;
      elapsedRatio: number;
      /** The spend ratio above which the active rule fires. */
      limitRatio: number;
      belowFloor: boolean;
    }
  | {
      ok: false;
      error: 'invalid_threshold' | 'invalid_cost' | 'invalid_clock';
    };

/**
 * Evaluates the pacing rule of a project for the month that contains `now`.
 *
 * @public
 */
export function evaluatePacing(input: PacingInput): PacingResult {
  const { now, monthToDateNetCost, monthlyThreshold, config } = input;
  if (!Number.isFinite(now.getTime()))
    return { ok: false, error: 'invalid_clock' };
  if (!Number.isFinite(monthlyThreshold) || monthlyThreshold <= 0) {
    return { ok: false, error: 'invalid_threshold' };
  }
  if (!Number.isFinite(monthToDateNetCost))
    return { ok: false, error: 'invalid_cost' };

  const progress = monthProgress(now);
  const spendRatio = monthToDateNetCost / monthlyThreshold;
  const limitRatio =
    config.mode === 'weekly'
      ? (progress.weekOfMonth * config.maxWeeklySharePct) / 100
      : progress.elapsedRatio * config.multiplier;
  const belowFloor = monthToDateNetCost < config.minCostFloor;
  const ruleFires = spendRatio > limitRatio;
  const alert = config.enabled && ruleFires && !belowFloor;

  let indicator: PacingIndicator;
  if (spendRatio <= progress.elapsedRatio) indicator = 'ON_TRACK';
  // WARNING and CRITICAL mean "an alert fires": with pacing disabled or below the floor, ahead of pace is AHEAD.
  else if (!alert) indicator = 'AHEAD';
  else indicator = spendRatio >= 1 ? 'CRITICAL' : 'WARNING';

  return {
    ok: true,
    periodKey: progress.periodKey,
    alert,
    indicator,
    rule: config.mode,
    spendRatio,
    elapsedRatio: progress.elapsedRatio,
    limitRatio,
    belowFloor,
  };
}
