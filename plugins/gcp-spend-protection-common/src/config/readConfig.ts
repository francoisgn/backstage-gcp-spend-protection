/**
 * Reader of the `gcpSpendProtection` configuration section (spec §6.3, SUITE.md §3 "Zod on every payload"). Each
 * section is validated on its own: an invalid one is reported by path (never by value) and switched off or dropped,
 * and the rest of the plugin keeps working.
 */
import { z } from 'zod';
import type { GrowthConfig } from '../engine/growth';
import type { PacingConfig } from '../engine/pacing';
import type { EnvironmentPolicy } from '../engine/guardrails';
import { GCP_SPEND_PROTECTION_CONFIG_ROOT } from '../constants';
import { DEFAULT_GROWTH_CONFIG, DEFAULT_PACING_CONFIG } from './defaults';

/** Built-in enforcement providers (ADR 0003). Billing unlinking is deliberately absent. @public */
export const ENFORCEMENT_PROVIDER_IDS = [
  'gcp-native-spend-cap',
  'reversible-workload-stop',
  'webhook',
  'dry-run',
] as const;
/** @public */
export type EnforcementProviderId = (typeof ENFORCEMENT_PROVIDER_IDS)[number];

/** @public */
export interface SpendProtectionConfig {
  mode: 'shadow' | 'active';
  mutationMode: 'api' | 'gitops';
  currency?: string;
  billingAccountId?: string;
  pubsub: {
    enabled: boolean;
    expectedAudience?: string;
    expectedServiceAccount?: string;
  };
  billingExport: {
    enabled: boolean;
    bigqueryTable?: string;
    location?: string;
    scanScheduleCron: string;
    maxBytesBilled: number;
  };
  environments: Record<string, EnvironmentPolicy>;
  pacing: PacingConfig;
  growthDetection: GrowthConfig & { enabled: boolean };
  alerts: { quietHoursToResolve: number };
  enforcement: {
    defaultProvider: EnforcementProviderId;
    webhook?: { url?: string };
  };
}

/** @public */
export interface ConfigIssue {
  /** Full key path, e.g. `gcpSpendProtection.pacing.multiplier`. */
  path: string;
  message: string;
  /** A boolean or number key with a malformed value: the backend refuses to start. */
  fatal?: boolean;
}

/** @public */
export type ReadConfigResult =
  | { configured: false }
  | { configured: true; config: SpendProtectionConfig; issues: ConfigIssue[] };

const ROOT = GCP_SPEND_PROTECTION_CONFIG_ROOT;
/**
 * Backstage substitutes `${ENV_VAR}` as a string, so a boolean or number key may arrive as text. Accepted: a real
 * boolean or exactly "true"/"false"; a finite number or a decimal string. Anything else is a **fatal** issue: a
 * switch must never fall back to its default because of a typo (it would fail open). A well-typed value out of range
 * is an ordinary issue (default applies, warning logged).
 */
const FATAL = { fatal: true } as const;
const bool = z.unknown().transform((v, ctx) => {
  if (typeof v === 'boolean') return v;
  if (v === 'true') return true;
  if (v === 'false') return false;
  ctx.addIssue({
    code: 'custom',
    message: 'must be true or false',
    params: FATAL,
  });
  return z.NEVER;
});
const DECIMAL = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;
const numeric = z.unknown().transform((v, ctx) => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && DECIMAL.test(v.trim())) return Number(v.trim());
  ctx.addIssue({ code: 'custom', message: 'must be a number', params: FATAL });
  return z.NEVER;
});
const nonNeg = numeric.pipe(z.number().nonnegative());
const pos = numeric.pipe(z.number().positive());
const int = (min: number) => numeric.pipe(z.number().int().min(min));

const pacingSchema = z.object({
  enabled: bool.default(DEFAULT_PACING_CONFIG.enabled),
  mode: z.enum(['proportional', 'weekly']).default(DEFAULT_PACING_CONFIG.mode),
  multiplier: pos.default(DEFAULT_PACING_CONFIG.multiplier),
  maxWeeklySharePct: numeric
    .pipe(z.number().positive().max(100))
    .default(DEFAULT_PACING_CONFIG.maxWeeklySharePct),
  minCostFloor: nonNeg.default(DEFAULT_PACING_CONFIG.minCostFloor),
});

const g = DEFAULT_GROWTH_CONFIG;
const growthSchema = z.object({
  baselineDays: int(1).default(g.baselineDays),
  minBaselineDays: int(1).default(g.minBaselineDays),
  minCost24h: nonNeg.default(g.minCost24h),
  criticalMinCost24h: nonNeg.default(g.criticalMinCost24h),
  criticalGrowthFactor: pos.default(g.criticalGrowthFactor),
  warningGrowthFactor: pos.default(g.warningGrowthFactor),
  infoGrowthFactor: pos.default(g.infoGrowthFactor),
  minRobustZ: nonNeg.default(g.minRobustZ),
  criticalDoublingHours: pos.default(g.criticalDoublingHours),
  baselineFloor: pos.default(g.baselineFloor),
});

const environmentSchema = z
  .object({
    defaultThreshold: pos.optional(),
    minSelfServiceThreshold: nonNeg.default(0),
    maxSelfServiceThreshold: pos,
    allowHardCap: bool.optional(),
    allowedCapModes: z
      .enum(['soft_only', 'soft_or_hard', 'hard_admin_only'])
      .optional(),
    defaultHardCapMarginPct: int(0).default(20),
    maxHardCapMarginPct: int(0).default(100),
  })
  .superRefine((e, ctx) => {
    if (e.allowHardCap !== undefined && e.allowedCapModes !== undefined) {
      const fromFlag = e.allowHardCap
        ? ['soft_or_hard', 'hard_admin_only']
        : ['soft_only'];
      if (!fromFlag.includes(e.allowedCapModes)) {
        ctx.addIssue({
          code: 'custom',
          path: ['allowedCapModes'],
          message: 'contradicts allowHardCap',
        });
      }
    }
    if (e.minSelfServiceThreshold > e.maxSelfServiceThreshold) {
      ctx.addIssue({
        code: 'custom',
        path: ['minSelfServiceThreshold'],
        message: 'is above maxSelfServiceThreshold',
      });
    }
    if (e.defaultHardCapMarginPct > e.maxHardCapMarginPct) {
      ctx.addIssue({
        code: 'custom',
        path: ['defaultHardCapMarginPct'],
        message: 'is above maxHardCapMarginPct',
      });
    }
  });

const pubsubSchema = z
  .object({
    enabled: bool.default(false),
    expectedAudience: z.string().min(1).optional(),
    expectedServiceAccount: z.string().min(1).optional(),
  })
  .superRefine((p, ctx) => {
    if (!p.enabled) return;
    if (!p.expectedAudience)
      ctx.addIssue({
        code: 'custom',
        path: ['expectedAudience'],
        message: 'is required when pubsub is enabled',
      });
    if (!p.expectedServiceAccount)
      ctx.addIssue({
        code: 'custom',
        path: ['expectedServiceAccount'],
        message: 'is required when pubsub is enabled',
      });
  });

// `<project>.<dataset>.<table>`: project ids (letters, digits, hyphens, optional `domain:` prefix), dataset and table
// names (letters, digits, underscores). Validated because the name is placed in SQL (identifiers cannot be bound).
const TABLE =
  /^[a-z][a-z0-9-]{4,28}[a-z0-9](?::[a-z0-9-]+)?\.[A-Za-z0-9_]{1,1024}\.[A-Za-z0-9_]{1,1024}$/;
const billingExportSchema = z
  .object({
    enabled: bool.default(false),
    bigqueryTable: z
      .string()
      .regex(TABLE, 'must be <project>.<dataset>.<table>')
      .optional(),
    location: z.string().min(1).optional(),
    scanScheduleCron: z.string().min(1).default('20 */2 * * *'),
    maxBytesBilled: int(1).default(1073741824),
  })
  .superRefine((b, ctx) => {
    if (b.enabled && !b.bigqueryTable)
      ctx.addIssue({
        code: 'custom',
        path: ['bigqueryTable'],
        message: 'is required when billingExport is enabled',
      });
  });

const enforcementSchema = z.object({
  defaultProvider: z
    .enum(ENFORCEMENT_PROVIDER_IDS)
    .default('gcp-native-spend-cap'),
  webhook: z
    .object({ url: z.string().url().startsWith('https://').optional() })
    .optional(),
});

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** @public */
export function readSpendProtectionConfig(raw: unknown): ReadConfigResult {
  if (raw === undefined || raw === null) return { configured: false };
  const issues: ConfigIssue[] = [];
  const report = (prefix: string, error: z.ZodError) => {
    for (const i of error.issues) {
      const path = [prefix, ...i.path.map(String)].filter(Boolean).join('.');
      // The message names the expectation, never the received value (no secret in logs).
      const fatal = i.code === 'custom' && (i as any).params?.fatal === true;
      issues.push({
        path,
        message: i.code === 'custom' ? i.message : `invalid (${i.code})`,
        ...(fatal ? { fatal: true } : {}),
      });
    }
  };
  if (!isObject(raw)) issues.push({ path: ROOT, message: 'must be an object' });
  const section: Record<string, unknown> = isObject(raw) ? raw : {};

  // Scalars parse `undefined` to their default; object sections parse a missing value as `{}`.
  const OBJECT_SECTIONS = [
    'pubsub',
    'billingExport',
    'pacing',
    'growthDetection',
    'alerts',
    'enforcement',
  ];
  function parse<T>(key: string, schema: z.ZodType<T>, fallback: T): T {
    const value =
      section[key] ?? (OBJECT_SECTIONS.includes(key) ? {} : undefined);
    const r = schema.safeParse(value);
    if (r.success) return r.data;
    report(`${ROOT}.${key}`, r.error);
    return fallback;
  }

  const mode = parse(
    'mode',
    z.enum(['shadow', 'active']).default('shadow'),
    'shadow',
  );
  const mutationMode = parse(
    'mutationMode',
    z.enum(['api', 'gitops']).default('api'),
    'api',
  );
  const currency = parse(
    'currency',
    z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    undefined,
  );
  const billingAccountId = parse(
    'billingAccountId',
    z.string().min(1).optional(),
    undefined,
  );
  const pubsub = parse('pubsub', pubsubSchema, { enabled: false });
  const billingExport = parse('billingExport', billingExportSchema, {
    enabled: false,
    scanScheduleCron: '20 */2 * * *',
    maxBytesBilled: 1073741824,
  });
  const pacing = parse('pacing', pacingSchema, {
    ...DEFAULT_PACING_CONFIG,
    enabled: false,
  });
  const growth = parse<GrowthConfig & { enabled: boolean }>(
    'growthDetection',
    growthSchema.transform(v => ({ enabled: true, ...v })),
    { enabled: false, ...DEFAULT_GROWTH_CONFIG },
  );
  const alerts = parse(
    'alerts',
    z.object({ quietHoursToResolve: pos.default(48) }),
    { quietHoursToResolve: 48 },
  );
  const enforcement = parse('enforcement', enforcementSchema, {
    defaultProvider: 'dry-run' as const,
  });

  const environments: Record<string, EnvironmentPolicy> = {};
  const rawEnvs = section.environments ?? {};
  if (!isObject(rawEnvs)) {
    issues.push({
      path: `${ROOT}.environments`,
      message: 'must be a map of environment name to policy',
    });
  } else {
    for (const [name, value] of Object.entries(rawEnvs)) {
      const r = environmentSchema.safeParse(value);
      if (!r.success) {
        report(`${ROOT}.environments.${name}`, r.error);
        continue;
      }
      const e = r.data;
      environments[name] = {
        defaultThreshold: e.defaultThreshold ?? e.maxSelfServiceThreshold,
        minSelfServiceThreshold: e.minSelfServiceThreshold,
        maxSelfServiceThreshold: e.maxSelfServiceThreshold,
        allowedCapModes:
          e.allowedCapModes ?? (e.allowHardCap ? 'soft_or_hard' : 'soft_only'),
        defaultHardCapMarginPct: e.defaultHardCapMarginPct,
        maxHardCapMarginPct: e.maxHardCapMarginPct,
      };
    }
  }

  return {
    configured: true,
    issues,
    config: {
      mode,
      mutationMode,
      currency,
      billingAccountId,
      pubsub,
      billingExport,
      environments,
      pacing,
      growthDetection: growth,
      alerts,
      enforcement,
    },
  };
}
