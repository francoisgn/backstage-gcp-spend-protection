import { evaluatePacing, monthProgress, PacingConfig } from './pacing';

const proportional: PacingConfig = {
  enabled: true,
  mode: 'proportional',
  multiplier: 1.25,
  maxWeeklySharePct: 25,
  minCostFloor: 50,
};
const weekly: PacingConfig = { ...proportional, mode: 'weekly' };

// 2026-11 has 30 days; day 10 at 00:00 UTC = 9 elapsed days = 216 h of 720 h = 0.3.
const day10 = new Date('2026-11-10T00:00:00Z');

describe('monthProgress', () => {
  it.each([
    ['2026-02-15T00:00:00Z', 28, 14 / 28],
    ['2028-02-15T00:00:00Z', 29, 14 / 29],
    ['2026-11-10T00:00:00Z', 30, 9 / 30],
    ['2026-12-01T12:00:00Z', 31, 0.5 / 31],
  ])('at %s, a %i-day month, elapsed ratio %f (UTC)', (iso, days, ratio) => {
    const p = monthProgress(new Date(iso));
    expect(p.daysInMonth).toBe(days);
    expect(p.elapsedRatio).toBeCloseTo(ratio, 10);
  });

  it('is 0 at the first instant of the month', () => {
    expect(monthProgress(new Date('2026-11-01T00:00:00Z')).elapsedRatio).toBe(
      0,
    );
  });

  it.each([
    ['2026-11-01T00:00:00Z', 1],
    ['2026-11-07T23:59:59Z', 1],
    ['2026-11-08T00:00:00Z', 2],
    ['2026-11-28T12:00:00Z', 4],
    ['2026-11-29T00:00:00Z', 5],
  ])('at %s the week of month is %i', (iso, week) => {
    expect(monthProgress(new Date(iso)).weekOfMonth).toBe(week);
  });

  it('uses the month key YYYY-MM in UTC', () => {
    expect(monthProgress(new Date('2026-11-30T23:30:00-02:00')).periodKey).toBe(
      '2026-12',
    );
  });
});

describe('evaluatePacing, proportional', () => {
  it('fires when spendRatio > elapsedRatio * multiplier (0.4 > 0.375) with indicator WARNING', () => {
    const r = evaluatePacing({
      now: day10,
      monthToDateNetCost: 400,
      monthlyThreshold: 1000,
      config: proportional,
    });
    expect(r).toMatchObject({
      ok: true,
      alert: true,
      indicator: 'WARNING',
      spendRatio: expect.closeTo(0.4),
      elapsedRatio: expect.closeTo(0.3),
      limitRatio: expect.closeTo(0.375),
      rule: 'proportional',
    });
  });

  it('does not fire when spendRatio equals the limit exactly (strict >), and fires just above it', () => {
    // 2026-11-16T00:00Z: 15 of 30 days = 0.5 exactly; limit 0.5 × 1.25 = 0.625.
    const mid = new Date('2026-11-16T00:00:00Z');
    const at = (cost: number) =>
      evaluatePacing({
        now: mid,
        monthToDateNetCost: cost,
        monthlyThreshold: 1000,
        config: proportional,
      });
    expect(at(625)).toMatchObject({
      ok: true,
      alert: false,
      limitRatio: 0.625,
    });
    expect(at(625.01)).toMatchObject({ ok: true, alert: true });
  });

  it('is ON_TRACK when spendRatio <= elapsedRatio', () => {
    const r = evaluatePacing({
      now: day10,
      monthToDateNetCost: 300,
      monthlyThreshold: 1000,
      config: proportional,
    });
    expect(r).toMatchObject({ ok: true, alert: false, indicator: 'ON_TRACK' });
  });

  it('is AHEAD when above elapsed but under the limit', () => {
    const r = evaluatePacing({
      now: day10,
      monthToDateNetCost: 350,
      monthlyThreshold: 1000,
      config: proportional,
    });
    expect(r).toMatchObject({ ok: true, alert: false, indicator: 'AHEAD' });
  });

  it('is CRITICAL when a rule fires and the budget is spent', () => {
    const r = evaluatePacing({
      now: day10,
      monthToDateNetCost: 1100,
      monthlyThreshold: 1000,
      config: proportional,
    });
    expect(r).toMatchObject({ ok: true, alert: true, indicator: 'CRITICAL' });
  });

  it('never fires below the cost floor, even far ahead of pace (day 1 noise)', () => {
    const r = evaluatePacing({
      now: new Date('2026-11-01T06:00:00Z'),
      monthToDateNetCost: 40,
      monthlyThreshold: 100,
      config: proportional,
    });
    expect(r).toMatchObject({
      ok: true,
      alert: false,
      indicator: 'AHEAD',
      belowFloor: true,
    });
  });

  it('fires at exactly the floor (floor is inclusive)', () => {
    const r = evaluatePacing({
      now: new Date('2026-11-01T06:00:00Z'),
      monthToDateNetCost: 50,
      monthlyThreshold: 100,
      config: proportional,
    });
    expect(r).toMatchObject({ ok: true, alert: true, belowFloor: false });
  });

  it('does not fire when pacing is disabled, but still computes the indicator', () => {
    const r = evaluatePacing({
      now: day10,
      monthToDateNetCost: 400,
      monthlyThreshold: 1000,
      config: { ...proportional, enabled: false },
    });
    expect(r).toMatchObject({ ok: true, alert: false, indicator: 'AHEAD' });
  });

  it('treats a negative month-to-date cost (credits) as on track', () => {
    const r = evaluatePacing({
      now: day10,
      monthToDateNetCost: -10,
      monthlyThreshold: 1000,
      config: proportional,
    });
    expect(r).toMatchObject({ ok: true, alert: false, indicator: 'ON_TRACK' });
  });
});

describe('evaluatePacing, weekly', () => {
  // Day 9 of the month = week 2, limit 2 * 25 % = 0.5
  const day9 = new Date('2026-11-09T12:00:00Z');

  it('fires when spendRatio > week * share (0.55 > 0.5)', () => {
    const r = evaluatePacing({
      now: day9,
      monthToDateNetCost: 550,
      monthlyThreshold: 1000,
      config: weekly,
    });
    expect(r).toMatchObject({
      ok: true,
      alert: true,
      rule: 'weekly',
      limitRatio: expect.closeTo(0.5),
    });
  });

  it('does not fire at 0.45', () => {
    const r = evaluatePacing({
      now: day9,
      monthToDateNetCost: 450,
      monthlyThreshold: 1000,
      config: weekly,
    });
    expect(r).toMatchObject({ ok: true, alert: false });
  });
});

describe('evaluatePacing, invalid input', () => {
  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses a threshold of %p without dividing by it',
    threshold => {
      const r = evaluatePacing({
        now: day10,
        monthToDateNetCost: 10,
        monthlyThreshold: threshold,
        config: proportional,
      });
      expect(r).toEqual({ ok: false, error: 'invalid_threshold' });
    },
  );

  it('refuses a non-finite cost', () => {
    const r = evaluatePacing({
      now: day10,
      monthToDateNetCost: Number.NaN,
      monthlyThreshold: 100,
      config: proportional,
    });
    expect(r).toEqual({ ok: false, error: 'invalid_cost' });
  });

  it('refuses an invalid clock', () => {
    const r = evaluatePacing({
      now: new Date('nope'),
      monthToDateNetCost: 1,
      monthlyThreshold: 100,
      config: proportional,
    });
    expect(r).toEqual({ ok: false, error: 'invalid_clock' });
  });
});
