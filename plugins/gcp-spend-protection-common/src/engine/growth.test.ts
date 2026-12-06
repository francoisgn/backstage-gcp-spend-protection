import {
  detectGrowth,
  doublingTimeHours,
  GrowthConfig,
  GrowthInput,
  median,
  medianAbsoluteDeviation,
} from './growth';

const config: GrowthConfig = {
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
};

/** A baseline of `days` days alternating around `level` (MAD > 0). */
const baseline = (days: number, level: number, spread = 5) =>
  Array.from(
    { length: days },
    (_, i) => level + (i % 2 === 0 ? spread : -spread),
  );

const input = (over: Partial<GrowthInput>): GrowthInput => ({
  dailyNetCosts: baseline(28, 100),
  last24h: 100,
  last6h: 25,
  prev6h: 25,
  config,
  ...over,
});

describe('median and MAD', () => {
  it.each([
    [[3, 1, 2], 2],
    [[4, 1, 3, 2], 2.5],
    [[5], 5],
  ])('median(%p) = %p', (values, expected) => {
    expect(median(values)).toBe(expected);
  });

  it('refuses an empty series', () => {
    expect(() => median([])).toThrow('empty');
  });

  it('computes the median absolute deviation', () => {
    // median 3, deviations 2,1,0,1,6 -> median 1
    expect(medianAbsoluteDeviation([1, 2, 3, 4, 9])).toBe(1);
  });
});

describe('doublingTimeHours', () => {
  it('is 6 * ln2 / ln(last6h / prev6h) when growing', () => {
    expect(doublingTimeHours(80, 20)).toBeCloseTo(3, 10);
    expect(doublingTimeHours(40, 20)).toBeCloseTo(6, 10);
  });

  it.each([
    [20, 20],
    [10, 20],
    [10, 0],
    [0, 0],
  ])('is null for last6h=%p, prev6h=%p (not growing or no base)', (l, p) => {
    expect(doublingTimeHours(l, p)).toBeNull();
  });
});

describe('detectGrowth', () => {
  it('is NONE for a normal day', () => {
    const r = detectGrowth(input({}));
    expect(r.severity).toBe('NONE');
    expect(r.growthFactor).toBeCloseTo(1, 5);
  });

  it('is NONE below minCost24h whatever the growth', () => {
    const r = detectGrowth(
      input({ dailyNetCosts: baseline(28, 1, 0.1), last24h: 49, last6h: 30 }),
    );
    expect(r.severity).toBe('NONE');
    expect(r.reason).toBe('below_min_cost');
  });

  it('is CRITICAL on growth >= 10 and z >= 3.5 above the critical floor', () => {
    const r = detectGrowth(input({ last24h: 1200, last6h: 300, prev6h: 300 }));
    expect(r.severity).toBe('CRITICAL');
    expect(r.growthFactor).toBeCloseTo(12, 5);
    expect(r.robustZ).toBeGreaterThanOrEqual(3.5);
  });

  it('is CRITICAL on a doubling time <= 6 h with growth >= 3', () => {
    // last6h 80 vs prev6h 20 -> doubling 3 h; growth = max(400, 4*80=320)/100 = 4
    const r = detectGrowth(input({ last24h: 400, last6h: 80, prev6h: 20 }));
    expect(r.doublingTimeHours).toBeCloseTo(3, 5);
    expect(r.severity).toBe('CRITICAL');
  });

  it('uses 4 * last6h when it is larger than last24h', () => {
    const r = detectGrowth(input({ last24h: 160, last6h: 100, prev6h: 100 }));
    expect(r.growthFactor).toBeCloseTo(4, 5);
  });

  it('is WARNING on growth >= 3 and z >= 3.5 under the critical cost floor', () => {
    const r = detectGrowth(input({ last24h: 140, last6h: 90, prev6h: 90 }));
    // growth = max(140, 360)/100 = 3.6; z = (140-100)/(1.4826*5) = 5.4
    expect(r.severity).toBe('WARNING');
  });

  it('is WARNING, not CRITICAL, when growth >= 10 but the cost is under criticalMinCost24h', () => {
    const r = detectGrowth(
      input({
        dailyNetCosts: baseline(28, 10, 1),
        last24h: 140,
        last6h: 35,
        prev6h: 35,
      }),
    );
    expect(r.growthFactor).toBeGreaterThanOrEqual(10);
    expect(r.severity).toBe('WARNING');
  });

  it('is INFO on growth >= 2 when z is low', () => {
    // wide baseline spread -> MAD 60 -> z small
    const r = detectGrowth(
      input({
        dailyNetCosts: baseline(28, 100, 60),
        last24h: 220,
        last6h: 55,
        prev6h: 55,
      }),
    );
    expect(r.robustZ).toBeLessThan(3.5);
    expect(r.severity).toBe('INFO');
  });

  it('caps at INFO with insufficient_history below minBaselineDays', () => {
    const r = detectGrowth(
      input({ dailyNetCosts: baseline(5, 100), last24h: 1200, last6h: 300 }),
    );
    expect(r.severity).toBe('INFO');
    expect(r.reason).toBe('insufficient_history');
    expect(r.historyDays).toBe(5);
  });

  it('keeps NONE (not INFO) with insufficient history when nothing grows', () => {
    const r = detectGrowth(input({ dailyNetCosts: baseline(3, 100) }));
    expect(r.severity).toBe('NONE');
  });

  it('uses only the last baselineDays points', () => {
    const old = Array.from({ length: 30 }, () => 10_000);
    const r = detectGrowth(
      input({ dailyNetCosts: [...old, ...baseline(28, 100)] }),
    );
    expect(r.baselineMedian).toBe(100);
    expect(r.historyDays).toBe(28);
  });

  it('floors MAD and the denominator on a zero baseline (new idle project), never NaN or Infinity', () => {
    const r = detectGrowth(
      input({
        dailyNetCosts: Array.from({ length: 28 }, () => 0),
        last24h: 200,
        last6h: 50,
        prev6h: 0,
      }),
    );
    expect(Number.isFinite(r.growthFactor)).toBe(true);
    expect(Number.isFinite(r.robustZ)).toBe(true);
    expect(r.growthFactor).toBe(200); // max(median 0, floor 1)
    expect(r.severity).toBe('CRITICAL');
  });

  it('floors MAD at 5 % of the baseline on a perfectly flat history', () => {
    const r = detectGrowth(
      input({
        dailyNetCosts: Array.from({ length: 28 }, () => 100),
        last24h: 160,
      }),
    );
    expect(r.baselineMad).toBe(5);
    expect(r.robustZ).toBeCloseTo(60 / (1.4826 * 5), 5);
  });

  it('refuses non-finite inputs', () => {
    expect(() => detectGrowth(input({ last24h: Number.NaN }))).toThrow(
      'invalid_cost',
    );
  });
});
