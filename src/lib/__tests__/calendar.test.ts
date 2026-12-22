import { describe, it, expect } from 'vitest';
import { parseStrongCsv } from '../csvParser';
import { buildMonthGrid, groupSessionsByDate, nearestMonth } from '../calendar';

describe('buildMonthGrid', () => {
  it('pads the month to whole weeks starting on Monday', () => {
    const grid = buildMonthGrid('2026-12'); // Dec 1 2026 is a Tuesday
    expect(grid).toHaveLength(5);
    expect(grid[0][0]).toEqual({ dateStr: '2026-11-30', dayOfMonth: 30, inMonth: false });
    expect(grid[0][1]).toEqual({ dateStr: '2026-12-01', dayOfMonth: 1, inMonth: true });
    expect(grid[4][6]).toEqual({ dateStr: '2027-01-03', dayOfMonth: 3, inMonth: false });
  });

  it.each([
    ['2027-02', 4, 28], // starts on a Monday, exactly four weeks
    ['2024-02', 5, 29], // leap year
    ['2026-03', 6, 31], // starts on a Sunday, contains a DST change
  ])('covers every day of %s once', (month, weeks, days) => {
    const grid = buildMonthGrid(month);
    expect(grid).toHaveLength(weeks);
    const inMonth = grid.flat().filter((d) => d.inMonth);
    expect(inMonth.map((d) => d.dayOfMonth)).toEqual(Array.from({ length: days }, (_, i) => i + 1));
  });
});

describe('groupSessionsByDate', () => {
  const sessions = parseStrongCsv(`Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE
2025-12-31 23:30:00,Late,1h,Squat (Barbell),1,100,5,0,0,,,
2026-01-01 07:00:00,Morning,1h,Squat (Barbell),1,100,5,0,0,,,
2026-01-01 18:00:00,Evening,1h,Squat (Barbell),1,100,5,0,0,,,
`);

  it('keeps every session on a day with more than one', () => {
    const byDay = groupSessionsByDate(sessions, 'day');
    expect(byDay.get('2026-01-01')?.map((s) => s.name)).toEqual(['Morning', 'Evening']);
    expect(byDay.get('2025-12-31')?.map((s) => s.name)).toEqual(['Late']);
  });

  it('groups by month and year', () => {
    expect([...groupSessionsByDate(sessions, 'month').keys()]).toEqual(['2025-12', '2026-01']);
    expect(groupSessionsByDate(sessions, 'year').get('2026')).toHaveLength(2);
  });
});

describe('nearestMonth', () => {
  it('returns the target when it is a candidate', () => {
    expect(nearestMonth('2026-05', ['2026-01', '2026-05', '2026-06'])).toBe('2026-05');
  });

  it('measures distance across year boundaries and prefers the later month on a tie', () => {
    expect(nearestMonth('2026-01', ['2025-11', '2026-06'])).toBe('2025-11');
    expect(nearestMonth('2026-05', ['2026-04', '2026-06'])).toBe('2026-06');
    expect(nearestMonth('2026-05', ['2026-06', '2026-04'])).toBe('2026-06');
  });

  it('returns null without candidates', () => {
    expect(nearestMonth('2026-05', [])).toBeNull();
  });
});
