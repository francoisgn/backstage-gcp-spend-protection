import {
  EnvironmentPolicy,
  evaluatePolicyChange,
  hardCapAmount,
  PolicyChangeRequest,
} from './guardrails';

const environments: Record<string, EnvironmentPolicy> = {
  'env-a': {
    defaultThreshold: 50,
    minSelfServiceThreshold: 10,
    maxSelfServiceThreshold: 500,
    allowedCapModes: 'soft_or_hard',
    defaultHardCapMarginPct: 20,
    maxHardCapMarginPct: 100,
  },
  'env-b': {
    defaultThreshold: 1000,
    minSelfServiceThreshold: 0,
    maxSelfServiceThreshold: 5000,
    allowedCapModes: 'soft_only',
    defaultHardCapMarginPct: 20,
    maxHardCapMarginPct: 100,
  },
  'env-c': {
    defaultThreshold: 1000,
    minSelfServiceThreshold: 0,
    maxSelfServiceThreshold: 5000,
    allowedCapModes: 'hard_admin_only',
    defaultHardCapMarginPct: 10,
    maxHardCapMarginPct: 50,
  },
};

const soft = (
  over: Partial<PolicyChangeRequest> = {},
): PolicyChangeRequest => ({
  environment: 'env-a',
  monthlyThreshold: 400,
  capMode: 'SOFT',
  ...over,
});
const hard = (over: Partial<PolicyChangeRequest> = {}): PolicyChangeRequest =>
  soft({
    capMode: 'HARD',
    hardCapConfirmed: true,
    hardCapMarginPct: 20,
    ...over,
  });

const run = (request: PolicyChangeRequest, isAdmin = false) =>
  evaluatePolicyChange({ environments, request, isAdmin });

describe('evaluatePolicyChange', () => {
  it('applies a soft cap within the ceiling', () => {
    expect(run(soft())).toEqual({ outcome: 'apply', hardCapMarginPct: null });
  });

  it('applies at exactly the ceiling (inclusive)', () => {
    expect(run(soft({ monthlyThreshold: 500 })).outcome).toBe('apply');
  });

  it('routes a threshold above the ceiling with a justification to an exception request', () => {
    expect(
      run(soft({ monthlyThreshold: 800, justification: 'ML training run' })),
    ).toEqual({
      outcome: 'exception',
      reason: 'above_ceiling',
      ceiling: 500,
      hardCapMarginPct: null,
    });
  });

  it('refuses above the ceiling without a justification', () => {
    expect(run(soft({ monthlyThreshold: 800, justification: '  ' }))).toEqual({
      outcome: 'reject',
      error: 'justification_required',
    });
  });

  it('lets an admin apply above the ceiling directly', () => {
    expect(run(soft({ monthlyThreshold: 800 }), true).outcome).toBe('apply');
  });

  it('refuses below the minimum self-service threshold', () => {
    expect(run(soft({ monthlyThreshold: 5 }))).toEqual({
      outcome: 'reject',
      error: 'below_minimum',
    });
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses an invalid threshold %p',
    t => {
      expect(run(soft({ monthlyThreshold: t }))).toEqual({
        outcome: 'reject',
        error: 'invalid_threshold',
      });
    },
  );

  it('refuses an environment missing from configuration (never defaulted)', () => {
    expect(run(soft({ environment: 'env-z' }))).toEqual({
      outcome: 'reject',
      error: 'unknown_environment',
    });
  });

  it('does not treat an inherited object key as an environment', () => {
    expect(run(soft({ environment: 'constructor' }))).toEqual({
      outcome: 'reject',
      error: 'unknown_environment',
    });
  });

  it('applies a confirmed hard cap with its margin where allowed', () => {
    expect(run(hard())).toEqual({ outcome: 'apply', hardCapMarginPct: 20 });
  });

  it('uses the environment default margin when none is given', () => {
    expect(run(hard({ hardCapMarginPct: undefined }))).toEqual({
      outcome: 'apply',
      hardCapMarginPct: 20,
    });
  });

  it('refuses a hard cap without explicit confirmation', () => {
    expect(run(hard({ hardCapConfirmed: false }))).toEqual({
      outcome: 'reject',
      error: 'confirmation_required',
    });
  });

  it('refuses a hard cap on a soft_only environment, even for an admin', () => {
    expect(run(hard({ environment: 'env-b' }), true)).toEqual({
      outcome: 'reject',
      error: 'hard_cap_not_allowed',
    });
  });

  it('allows a hard cap on hard_admin_only to an admin only', () => {
    expect(run(hard({ environment: 'env-c', hardCapMarginPct: 10 }))).toEqual({
      outcome: 'reject',
      error: 'hard_cap_not_allowed',
    });
    expect(
      run(hard({ environment: 'env-c', hardCapMarginPct: 10 }), true).outcome,
    ).toBe('apply');
  });

  it.each([-1, 101, 2.5, Number.NaN])('refuses a margin of %p', m => {
    expect(run(hard({ hardCapMarginPct: m }))).toEqual({
      outcome: 'reject',
      error: 'invalid_margin',
    });
  });

  it('routes a hard cap above the ceiling to an exception, keeping its margin', () => {
    expect(
      run(hard({ monthlyThreshold: 900, justification: 'peak' })),
    ).toMatchObject({
      outcome: 'exception',
      hardCapMarginPct: 20,
    });
  });
});

describe('hardCapAmount', () => {
  it('is threshold * (1 + margin / 100)', () => {
    expect(hardCapAmount(100, 20)).toBeCloseTo(120, 10);
    expect(hardCapAmount(1000, 0)).toBe(1000);
  });
});
