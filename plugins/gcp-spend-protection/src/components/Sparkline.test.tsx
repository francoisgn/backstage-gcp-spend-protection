import { render, screen } from '@testing-library/react';
import { Sparkline } from './Sparkline';

describe('Sparkline', () => {
  it('draws one point per day, scaled to the highest day, with an accessible summary', () => {
    const days = [
      { date: '2026-11-01', netCost: 0 },
      { date: '2026-11-02', netCost: 10 },
      { date: '2026-11-03', netCost: 5 },
    ];
    const { container } = render(<Sparkline points={days} label="Demo A" />);
    const line = container.querySelector('polyline')!;
    expect(line.getAttribute('points')!.trim().split(/\s+/)).toHaveLength(3);
    expect(
      screen.getByRole('img', { name: /Demo A.*30-day.*max 10/i }),
    ).toBeInTheDocument();
  });

  it('draws a flat line when every day is zero (no division by zero)', () => {
    const { container } = render(
      <Sparkline
        points={[
          { date: 'a', netCost: 0 },
          { date: 'b', netCost: 0 },
        ]}
        label="x"
      />,
    );
    expect(
      container.querySelector('polyline')!.getAttribute('points'),
    ).not.toMatch(/NaN|Infinity/);
  });

  it('says there is no data instead of an empty chart', () => {
    render(<Sparkline points={[]} label="x" />);
    expect(screen.getByText(/no data/i)).toBeInTheDocument();
  });
});
