import { detectGrowth } from '../engine/growth';
import { evaluatePacing } from '../engine/pacing';
import {
  DEFAULT_GROWTH_CONFIG,
  DEFAULT_PACING_CONFIG,
} from '../config/defaults';
import { simulateProjectCosts, SimulationScenario } from './simulator';

const now = new Date('2026-11-20T10:30:00Z');
const base = { projectId: 'demo-project-001', monthlyThreshold: 3000, now };

const run = (scenario: SimulationScenario, seed = 'seed-1') => {
  const sim = simulateProjectCosts({ ...base, scenario, seed });
  const growth = detectGrowth({
    dailyNetCosts: sim.dailyNetCosts,
    last24h: sim.last24h,
    last6h: sim.last6h,
    prev6h: sim.prev6h,
    config: DEFAULT_GROWTH_CONFIG,
  });
  const pacing = evaluatePacing({
    now,
    monthToDateNetCost: sim.monthToDateNetCost,
    monthlyThreshold: base.monthlyThreshold,
    config: DEFAULT_PACING_CONFIG,
  });
  return { sim, growth, pacing };
};

describe('simulateProjectCosts', () => {
  it('is deterministic for a seed and varies with the seed', () => {
    const a = simulateProjectCosts({ ...base, scenario: 'normal', seed: 'x' });
    const b = simulateProjectCosts({ ...base, scenario: 'normal', seed: 'x' });
    const c = simulateProjectCosts({ ...base, scenario: 'normal', seed: 'y' });
    expect(a).toEqual(b);
    expect(a.dailyNetCosts).not.toEqual(c.dailyNetCosts);
  });

  it('returns 28+ complete days oldest first, 72 hourly points ending before now, no negative cost', () => {
    const { sim } = run('normal');
    expect(sim.dailyNetCosts.length).toBeGreaterThanOrEqual(28);
    expect(sim.hourly).toHaveLength(72);
    const last = sim.hourly[sim.hourly.length - 1];
    expect(last.hourStart.toISOString()).toBe('2026-11-20T09:00:00.000Z');
    expect(sim.hourly.every(h => h.netCost >= 0)).toBe(true);
    expect(sim.dailyNetCosts.every(c => c >= 0)).toBe(true);
  });

  it('keeps the series consistent: last24h is the sum of the last 24 hourly points', () => {
    const { sim } = run('explosion');
    const sum = sim.hourly.slice(-24).reduce((s, h) => s + h.netCost, 0);
    expect(sim.last24h).toBeCloseTo(sum, 6);
    expect(sim.last6h).toBeCloseTo(
      sim.hourly.slice(-6).reduce((s, h) => s + h.netCost, 0),
      6,
    );
    expect(sim.prev6h).toBeCloseTo(
      sim.hourly.slice(-12, -6).reduce((s, h) => s + h.netCost, 0),
      6,
    );
  });

  it('normal: no growth alert and pacing does not fire', () => {
    const { growth, pacing } = run('normal');
    expect(growth.severity).toBe('NONE');
    expect(pacing).toMatchObject({ ok: true, alert: false });
  });

  it('pacing-violation: pacing fires, growth is not CRITICAL', () => {
    const { growth, pacing } = run('pacing-violation');
    expect(pacing).toMatchObject({ ok: true, alert: true });
    expect(growth.severity).not.toBe('CRITICAL');
  });

  it('explosion: growth is CRITICAL', () => {
    const { growth } = run('explosion');
    expect(growth.severity).toBe('CRITICAL');
  });

  it.each(['seed-2', 'seed-3', 'another'])(
    'holds the three contracts for seed %s',
    seed => {
      expect(run('normal', seed).growth.severity).toBe('NONE');
      expect(run('pacing-violation', seed).pacing).toMatchObject({
        alert: true,
      });
      expect(run('explosion', seed).growth.severity).toBe('CRITICAL');
    },
  );

  it('refuses an unknown scenario', () => {
    expect(() =>
      simulateProjectCosts({
        ...base,
        scenario: 'boom' as SimulationScenario,
        seed: 'x',
      }),
    ).toThrow('unknown scenario');
  });
});
