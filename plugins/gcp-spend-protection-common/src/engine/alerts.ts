/**
 * Alert deduplication state machine (spec §4.2, ADR 0005). Pure: the caller persists what it returns.
 *
 * OPEN --ack(note)--> ACKNOWLEDGED --(new period | quiet hours)--> RESOLVED
 * OPEN --(new period | quiet hours)--> RESOLVED
 * A repeated signal on OPEN or ACKNOWLEDGED counts an occurrence and never reopens; after RESOLVED it opens a new
 * alert.
 */
import { z } from 'zod';

/** @public */
export type SignalType = 'BUDGET' | 'PACING' | 'GROWTH';
/** @public */
export type AlertSeverity = 'INFO' | 'WARNING' | 'CRITICAL';
/** @public */
export type AlertStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
/** @public */
export type BudgetBasis = 'ACTUAL' | 'FORECAST';

/** @public */
export interface AlertSignal {
  projectId: string;
  signalType: SignalType;
  severity: AlertSeverity;
  /** `YYYY-MM` billing period. */
  periodKey: string;
  /** Budget signals only: the crossed threshold, in percent of the budget. */
  thresholdPct?: number;
  /** Budget signals only. */
  basis?: BudgetBasis;
  currentCost: number;
  observedAt: Date;
  details?: Record<string, unknown>;
}

/** @public */
export interface SpendAlert {
  dedupKey: string;
  projectId: string;
  signalType: SignalType;
  severity: AlertSeverity;
  periodKey: string;
  thresholdPct?: number;
  basis?: BudgetBasis;
  status: AlertStatus;
  currentCost: number;
  occurrences: number;
  openedAt: Date;
  lastSignalAt: Date;
  acknowledgedAt?: Date;
  ackedBy?: string;
  ackedNote?: string;
  resolvedAt?: Date;
  resolution?: 'new_period' | 'quiet';
  details: Record<string, unknown>;
}

const RANK: Record<AlertSeverity, number> = {
  INFO: 1,
  WARNING: 2,
  CRITICAL: 3,
};
const maxSeverity = (a: AlertSeverity, b: AlertSeverity) =>
  RANK[a] >= RANK[b] ? a : b;

/** @public */
export function alertDedupKey(signal: AlertSignal): string {
  const base = `${signal.projectId}|${signal.signalType}|${signal.periodKey}`;
  return signal.signalType === 'BUDGET'
    ? `${base}|${signal.basis ?? 'ACTUAL'}:${signal.thresholdPct ?? 0}`
    : base;
}

/** @public */
export type ApplySignalResult =
  | { action: 'create'; alert: SpendAlert }
  | { action: 'update'; alert: SpendAlert };

/**
 * Applies a signal to the current non-resolved alert of its key (or to `undefined` when there is none, or to the
 * latest RESOLVED one, which then stays untouched and a new alert is created).
 *
 * @public
 */
export function applySignal(
  existing: SpendAlert | undefined,
  signal: AlertSignal,
): ApplySignalResult {
  const dedupKey = alertDedupKey(signal);
  if (!existing || existing.status === 'RESOLVED') {
    if (existing && existing.dedupKey !== dedupKey)
      throw new Error('dedup key mismatch');
    return {
      action: 'create',
      alert: {
        dedupKey,
        projectId: signal.projectId,
        signalType: signal.signalType,
        severity: signal.severity,
        periodKey: signal.periodKey,
        thresholdPct: signal.thresholdPct,
        basis: signal.basis,
        status: 'OPEN',
        currentCost: signal.currentCost,
        occurrences: 1,
        openedAt: signal.observedAt,
        lastSignalAt: signal.observedAt,
        details: { ...(signal.details ?? {}) },
      },
    };
  }
  if (existing.dedupKey !== dedupKey) throw new Error('dedup key mismatch');
  const details = { ...existing.details, ...(signal.details ?? {}) };
  let severity = existing.severity;
  if (existing.status === 'OPEN') {
    severity = maxSeverity(existing.severity, signal.severity);
  } else if (RANK[signal.severity] > RANK[existing.severity]) {
    // ACKNOWLEDGED: never reopened (spec §4.2); a higher severity is recorded for the admin queue.
    const previous = details.escalatedAfterAck as AlertSeverity | undefined;
    details.escalatedAfterAck = previous
      ? maxSeverity(previous, signal.severity)
      : signal.severity;
  }
  return {
    action: 'update',
    alert: {
      ...existing,
      severity,
      currentCost: signal.currentCost,
      occurrences: existing.occurrences + 1,
      lastSignalAt: signal.observedAt,
      details,
    },
  };
}

/** @public */
export type AcknowledgeResult =
  | { ok: true; alert: SpendAlert }
  | { ok: false; error: 'note_required' | 'invalid_transition' };

/** OPEN to ACKNOWLEDGED, with a mandatory note (spec §4.2). The actor is the lowercased e-mail key. @public */
export function acknowledgeAlert(
  alert: SpendAlert,
  actorEmail: string,
  note: string,
  now: Date,
): AcknowledgeResult {
  const trimmed = note.trim();
  if (!trimmed) return { ok: false, error: 'note_required' };
  if (alert.status !== 'OPEN')
    return { ok: false, error: 'invalid_transition' };
  return {
    ok: true,
    alert: {
      ...alert,
      status: 'ACKNOWLEDGED',
      ackedBy: actorEmail.trim().toLowerCase(),
      ackedNote: trimmed,
      acknowledgedAt: now,
    },
  };
}

/** Resolves an OPEN or ACKNOWLEDGED alert on a new billing period or after `quietHours` without a signal. @public */
export function resolveIfStale(
  alert: SpendAlert,
  now: Date,
  currentPeriodKey: string,
  quietHours: number,
): { resolved: boolean; alert: SpendAlert } {
  if (alert.status === 'RESOLVED') return { resolved: false, alert };
  let resolution: SpendAlert['resolution'];
  if (alert.periodKey !== currentPeriodKey) resolution = 'new_period';
  else if (
    now.getTime() - alert.lastSignalAt.getTime() >=
    quietHours * 3_600_000
  )
    resolution = 'quiet';
  if (!resolution) return { resolved: false, alert };
  return {
    resolved: true,
    alert: { ...alert, status: 'RESOLVED', resolution, resolvedAt: now },
  };
}

/** Budget crossing severity (ADR 0005): actual ≥ 100 % CRITICAL, ≥ 90 % WARNING, else INFO; forecast WARNING. @public */
export function budgetSeverity(
  thresholdPct: number,
  basis: BudgetBasis,
): AlertSeverity {
  if (basis === 'FORECAST') return 'WARNING';
  if (thresholdPct >= 100) return 'CRITICAL';
  if (thresholdPct >= 90) return 'WARNING';
  return 'INFO';
}

/**
 * Budget notification published by Cloud Billing to Pub/Sub: data fields and message attributes as documented in
 * https://docs.cloud.google.com/billing/docs/how-to/budgets-programmatic-notifications (read 2026-12-06). Unknown
 * fields are ignored (forward compatible).
 */
const budgetDataSchema = z.object({
  budgetDisplayName: z.string().optional(),
  costAmount: z.number().finite(),
  costIntervalStart: z.string().datetime({ offset: true }),
  budgetAmount: z.number().finite(),
  budgetAmountType: z.string().optional(),
  alertThresholdExceeded: z.number().finite().optional(),
  forecastThresholdExceeded: z.number().finite().optional(),
  currencyCode: z.string().min(1),
});
const budgetAttributesSchema = z.object({
  billingAccountId: z.string().optional(),
  budgetId: z.string().min(1),
  schemaVersion: z.string().optional(),
});

/** @public */
export interface BudgetNotification {
  budgetId: string;
  billingAccountId?: string;
  budgetDisplayName?: string;
  costAmount: number;
  costIntervalStart: string;
  budgetAmount: number;
  currencyCode: string;
  alertThresholdExceeded?: number;
  forecastThresholdExceeded?: number;
}

/** @public */
export function parseBudgetNotification(
  data: unknown,
  attributes: unknown,
): { ok: true; value: BudgetNotification } | { ok: false; error: string } {
  const d = budgetDataSchema.safeParse(data);
  if (!d.success)
    return {
      ok: false,
      error: `invalid data: ${d.error.issues
        .map(i => i.path.join('.'))
        .join(', ')}`,
    };
  const a = budgetAttributesSchema.safeParse(attributes);
  if (!a.success)
    return {
      ok: false,
      error: `invalid attributes: ${a.error.issues
        .map(i => i.path.join('.'))
        .join(', ')}`,
    };
  return {
    ok: true,
    value: {
      budgetId: a.data.budgetId,
      billingAccountId: a.data.billingAccountId,
      budgetDisplayName: d.data.budgetDisplayName,
      costAmount: d.data.costAmount,
      costIntervalStart: d.data.costIntervalStart,
      budgetAmount: d.data.budgetAmount,
      currencyCode: d.data.currencyCode,
      alertThresholdExceeded: d.data.alertThresholdExceeded,
      forecastThresholdExceeded: d.data.forecastThresholdExceeded,
    },
  };
}

const periodOf = (iso: string) => {
  const d = new Date(iso);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(
    2,
    '0',
  )}`;
};

/** One signal per crossed threshold (actual and forecast); none when no threshold is exceeded. @public */
export function budgetNotificationToSignals(
  n: BudgetNotification,
  projectId: string,
  observedAt: Date,
): AlertSignal[] {
  const periodKey = periodOf(n.costIntervalStart);
  const out: AlertSignal[] = [];
  const add = (fraction: number | undefined, basis: BudgetBasis) => {
    if (fraction === undefined) return;
    const thresholdPct = Math.round(fraction * 100);
    out.push({
      projectId,
      signalType: 'BUDGET',
      severity: budgetSeverity(thresholdPct, basis),
      periodKey,
      thresholdPct,
      basis,
      currentCost: n.costAmount,
      observedAt,
      details: {
        budgetAmount: n.budgetAmount,
        currency: n.currencyCode,
        budgetId: n.budgetId,
      },
    });
  };
  add(n.alertThresholdExceeded, 'ACTUAL');
  add(n.forecastThresholdExceeded, 'FORECAST');
  return out;
}
