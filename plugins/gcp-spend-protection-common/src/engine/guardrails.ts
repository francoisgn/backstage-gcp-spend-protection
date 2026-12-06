/**
 * Policy guardrails (spec §4.1–§4.2, ADR 0005): decides whether a threshold or cap-mode change applies at once,
 * becomes an exception request for FinOps, or is refused. Pure.
 */

/** @public */
export type CapMode = 'SOFT' | 'HARD';
/** Cap modes an environment allows. The spec's `allowHardCap: true | false` maps to the first two. @public */
export type AllowedCapModes = 'soft_only' | 'soft_or_hard' | 'hard_admin_only';

/** @public */
export interface EnvironmentPolicy {
  defaultThreshold: number;
  minSelfServiceThreshold: number;
  maxSelfServiceThreshold: number;
  allowedCapModes: AllowedCapModes;
  defaultHardCapMarginPct: number;
  maxHardCapMarginPct: number;
}

/** @public */
export interface PolicyChangeRequest {
  /** Environment name of the project, as gcp-core resolves it (an adopter value). */
  environment: string;
  monthlyThreshold: number;
  capMode: CapMode;
  hardCapMarginPct?: number;
  /** The explicit checkbox of the impact warning (spec §4.1). */
  hardCapConfirmed?: boolean;
  justification?: string;
}

/** @public */
export type GuardrailError =
  | 'unknown_environment'
  | 'invalid_threshold'
  | 'below_minimum'
  | 'justification_required'
  | 'hard_cap_not_allowed'
  | 'confirmation_required'
  | 'invalid_margin';

/** @public */
export type PolicyDecision =
  | { outcome: 'apply'; hardCapMarginPct: number | null }
  | {
      outcome: 'exception';
      reason: 'above_ceiling';
      ceiling: number;
      hardCapMarginPct: number | null;
    }
  | { outcome: 'reject'; error: GuardrailError };

/** @public */
export function evaluatePolicyChange(args: {
  environments: Readonly<Record<string, EnvironmentPolicy>>;
  request: PolicyChangeRequest;
  /** Holds `gcp.spend.admin.manage`. */
  isAdmin: boolean;
}): PolicyDecision {
  const { environments, request, isAdmin } = args;
  if (
    !Object.prototype.hasOwnProperty.call(environments, request.environment)
  ) {
    return { outcome: 'reject', error: 'unknown_environment' };
  }
  const env = environments[request.environment];
  const t = request.monthlyThreshold;
  if (!Number.isFinite(t) || t <= 0)
    return { outcome: 'reject', error: 'invalid_threshold' };
  if (t < env.minSelfServiceThreshold && !isAdmin) {
    return { outcome: 'reject', error: 'below_minimum' };
  }

  let margin: number | null = null;
  if (request.capMode === 'HARD') {
    const allowed =
      env.allowedCapModes === 'soft_or_hard' ||
      (env.allowedCapModes === 'hard_admin_only' && isAdmin);
    if (!allowed) return { outcome: 'reject', error: 'hard_cap_not_allowed' };
    if (request.hardCapConfirmed !== true) {
      return { outcome: 'reject', error: 'confirmation_required' };
    }
    margin = request.hardCapMarginPct ?? env.defaultHardCapMarginPct;
    if (
      !Number.isInteger(margin) ||
      margin < 0 ||
      margin > env.maxHardCapMarginPct
    ) {
      return { outcome: 'reject', error: 'invalid_margin' };
    }
  }

  if (t > env.maxSelfServiceThreshold && !isAdmin) {
    if (!request.justification?.trim()) {
      return { outcome: 'reject', error: 'justification_required' };
    }
    return {
      outcome: 'exception',
      reason: 'above_ceiling',
      ceiling: env.maxSelfServiceThreshold,
      hardCapMarginPct: margin,
    };
  }
  return { outcome: 'apply', hardCapMarginPct: margin };
}

/** Spend at which a hard cap triggers: `threshold * (1 + marginPct / 100)` (spec §4.1). @public */
export function hardCapAmount(
  monthlyThreshold: number,
  marginPct: number,
): number {
  return monthlyThreshold * (1 + marginPct / 100);
}
