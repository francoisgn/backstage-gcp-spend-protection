import type { GrowthConfig } from '../engine/growth';
import type { PacingConfig } from '../engine/pacing';

/** Pacing defaults of spec §6.3. @public */
export const DEFAULT_PACING_CONFIG: PacingConfig = Object.freeze({
  enabled: true,
  mode: 'proportional',
  multiplier: 1.25,
  maxWeeklySharePct: 25,
  minCostFloor: 50,
});

/** Growth defaults of spec §6.3, plus `infoGrowthFactor` and `baselineFloor` (ADR 0005). @public */
export const DEFAULT_GROWTH_CONFIG: GrowthConfig = Object.freeze({
  baselineDays: 28,
  minBaselineDays: 7,
  minCost24h: 50,
  criticalMinCost24h: 150,
  criticalGrowthFactor: 10,
  warningGrowthFactor: 3,
  infoGrowthFactor: 2,
  minRobustZ: 3.5,
  criticalDoublingHours: 6,
  baselineFloor: 1,
});
