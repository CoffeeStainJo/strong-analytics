import { addDays, format } from 'date-fns';
import { describe, it, expect } from 'vitest';
import { parseStrongCsv } from '../csvParser';
import { analyzeExercisePlateaus, PlateauDetectionOptions } from '../plateauDetector';

type SetInput = [weight: number, reps: number, rpe?: number | null, order?: string];
interface SessionInput {
  sets: SetInput[];
  day?: number;
  name?: string;
  notes?: string;
  /** Other exercises performed first */
  before?: number;
}

const HEADER =
  'Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE';

/** Builds a history for one exercise, weekly unless `day` says otherwise. */
function build(history: (SetInput[] | SessionInput)[], exercise = 'Bench Press (Barbell)') {
  const rows = history.flatMap((entry, i) => {
    const s: SessionInput = Array.isArray(entry) ? { sets: entry } : entry;
    const date = format(addDays(new Date(2026, 5, 1), s.day ?? i * 7), 'yyyy-MM-dd');
    const prefix = `${date} 10:00:00,${s.name ?? 'Workout'},1h`;
    const fillers = Array.from(
      { length: s.before ?? 0 },
      (_, n) => `${prefix},Filler ${n},1,10,10,0,0,,${s.notes ?? ''},`
    );
    const sets = s.sets.map(
      ([weight, reps, rpe, order], n) =>
        `${prefix},${exercise},${order ?? n + 1},${weight},${reps},0,0,,${s.notes ?? ''},${rpe ?? ''}`
    );
    return [...fillers, ...sets];
  });
  return parseStrongCsv([HEADER, ...rows].join('\n'));
}

function radar(
  history: (SetInput[] | SessionInput)[],
  options: PlateauDetectionOptions = {},
  exercise = 'Bench Press (Barbell)'
) {
  return analyzeExercisePlateaus(build(history, exercise), options).find(
    (r) => r.exerciseName === exercise
  )!;
}

const repeat = (sets: SetInput[], times: number) => Array.from({ length: times }, () => sets);

describe('plateau', () => {
  const flat: SetInput[] = [[100, 5, 9]];

  it('moves from consolidating to warning to plateaued as flat sessions add up', () => {
    const statuses = [1, 2, 3, 4, 5].map((n) => radar(repeat(flat, n)).status);
    expect(statuses).toEqual(['new', 'consolidating', 'consolidating', 'warning', 'plateaued']);
    expect(radar(repeat(flat, 5))).toMatchObject({
      stalledSessionsCount: 5,
      daysWithoutProgress: 28,
    });
  });

  it('needs enough calendar days, not just sessions', () => {
    const every = (days: number, count: number) =>
      radar(Array.from({ length: count }, (_, i) => ({ sets: flat, day: i * days }))).status;
    expect(every(2, 6)).toBe('consolidating'); // 10 days
    expect(every(3, 6)).toBe('warning'); // 15 days
    expect(every(3, 8)).toBe('plateaued'); // 21 days
  });

  it('requires high effort', () => {
    expect(radar(repeat([[95, 5, 7]], 6)).status).toBe('consolidating');
    expect(radar(repeat([[95, 5, 8]], 6)).status).toBe('warning');
    expect(radar(repeat([[95, 5, 8.5]], 6)).status).toBe('plateaued');
  });

  it('never goes beyond a warning when RPE is not logged', () => {
    const report = radar(repeat([[100, 5]], 8));
    expect(report.status).toBe('warning');
    expect(report.recommendation).toContain('Log RPE');
  });

  it('treats sets marked as failure as RPE 10', () => {
    expect(radar(repeat([[100, 5, null, 'F']], 5)).status).toBe('plateaued');
  });

  it('respects a higher session threshold', () => {
    expect(radar(repeat(flat, 5), { thresholdSessions: 7 }).status).toBe('consolidating');
    expect(radar(repeat(flat, 6), { thresholdSessions: 7 }).status).toBe('warning');
    expect(radar(repeat(flat, 7), { thresholdSessions: 7 }).status).toBe('plateaued');
  });

  it('is not cleared by rebounding from an off day', () => {
    const report = radar([flat, flat, flat, [[100, 4, 9]], flat]);
    expect(report.status).toBe('plateaued');
  });

  it('restarts the count after a win', () => {
    expect(radar([...repeat(flat, 5), [[102.5, 5, 9]]])).toMatchObject({
      status: 'progressing',
      stalledSessionsCount: 0,
    });
    expect(radar([...repeat(flat, 5), ...repeat([[102.5, 5, 9]], 3)])).toMatchObject({
      status: 'consolidating',
      stalledSessionsCount: 3,
    });
  });
});

describe('progression wins', () => {
  it.each<[string, SetInput[], SetInput[], string]>([
    ['one more rep on the top set', [[90, 9, 9]], [[90, 10, 9]], 'reps'],
    ['a heavier top set', [[90, 8, 8.5]], [[92.5, 8, 9]], 'load'],
    [
      'two more total reps',
      [[90, 9, 8], [90, 8, 8.5], [90, 8, 9]],
      [[90, 9, 8], [90, 9, 8.5], [90, 9, 9]],
      'total-reps',
    ],
    ['the same work a full RPE lower', [[95, 5, 9]], [[95, 5, 8]], 'efficiency'],
    ['a higher e1RM in another bracket', [[90, 10, 9]], [[97.5, 8, 9]], 'e1rm'],
  ])('counts %s', (_, before, after, win) => {
    expect(radar([before, after])).toMatchObject({ status: 'progressing', lastWin: win });
  });

  it.each<[string, SetInput[], SetInput[]]>([
    ['a rep gained by pushing a full RPE harder', [[90, 9, 8]], [[90, 10, 9]]],
    ['one extra back-off rep', [[95, 5, 9], [95, 5, 9], [95, 4, 9]], repeat([[95, 5, 9]], 3).flat()],
    ['RPE half a point lower', [[95, 5, 9]], [[95, 5, 8.5]]],
    ['a bracket change at about the same e1RM', [[90, 10, 9]], [[95, 8, 9]]],
    ['more reps by adding sets', [[90, 8, 9]], [[90, 8, 9], [90, 8, 9]]],
  ])('does not count %s', (_, before, after) => {
    expect(radar([before, after]).status).toBe('consolidating');
  });

  it('follows the double progression example', () => {
    const s1: SetInput[] = [[95, 5, 9], [95, 5, 9], [95, 4, 9]];
    const s2: SetInput[] = [[95, 5, 9], [95, 5, 9], [95, 5, 9]];
    const s3: SetInput[] = [[95, 5, 8], [95, 5, 8], [95, 5, 8]];
    expect(radar([s1, s2]).status).toBe('consolidating');
    expect(radar([s1, s2, s3])).toMatchObject({ status: 'progressing', lastWin: 'efficiency' });
  });
});

describe('regression', () => {
  const base = repeat([[100, 5, 9]], 3);

  it('needs two consecutive drops at equal or higher effort', () => {
    expect(radar([...base, [[94, 5, 9]]]).status).toBe('consolidating');
    expect(radar([...base, [[94, 5, 9]], [[94, 5, 9]]]).status).toBe('regressing');
    expect(radar([...base, [[94, 5, 9]], [[100, 5, 9]]]).status).not.toBe('regressing');
  });

  it('ignores lighter days with lower effort', () => {
    expect(radar([...base, [[88, 5, 7]], [[88, 5, 7]]]).status).not.toBe('regressing');
  });

  it('does not let one off day or light day change the plateau state', () => {
    for (const dip of [[[94, 5, 9]], [[88, 5, 7]]] as SetInput[][]) {
      const after = (flatSessions: number) =>
        radar([...repeat([[100, 5, 9]], flatSessions), dip]).status;
      expect([3, 4, 5].map(after)).toEqual(['consolidating', 'warning', 'plateaued']);
    }
  });

  it('flags a severe crash at RPE 9+ right away', () => {
    expect(radar([...base, [[88, 5, 9.5]]]).status).toBe('regressing');
  });

  it('without RPE, only counts drops where the load was not reduced', () => {
    const noRpe = repeat([[100, 8]], 3);
    expect(radar([...noRpe, [[90, 8]], [[90, 8]]]).status).not.toBe('regressing');
    expect(radar([...noRpe, [[100, 5]], [[100, 5]]]).status).toBe('regressing');
  });

  it('does not read a forgotten RPE as a drop', () => {
    const history = [...repeat([[100, 5, 7.5]], 3), ...repeat([[100, 5]], 2)];
    expect(radar(history).status).not.toBe('regressing');
  });
});

describe('sessions that are left out', () => {
  const flat: SetInput[] = [[100, 5, 9]];

  it('skips deloads named in the title or notes, or in the configured week', () => {
    const light: SetInput[] = [[70, 5, 9]];
    const expected = { status: 'consolidating', stalledSessionsCount: 3 };
    expect(radar([...repeat(flat, 3), { sets: light, name: 'Push (Deload)' }])).toMatchObject(expected);
    expect(radar([...repeat(flat, 3), { sets: light, notes: 'deload week' }])).toMatchObject(expected);
    // Fourth session is on Monday 22 June 2026
    expect(
      radar([...repeat(flat, 3), light], { lastDeloadDate: '2026-06-25' })
    ).toMatchObject(expected);
  });

  it('skips sessions without a set at RPE 7 or higher', () => {
    expect(radar([...repeat(flat, 3), [[100, 5, 6]]]).stalledSessionsCount).toBe(3);
  });

  it('skips sessions where the exercise came later than usual, unless it is a win', () => {
    const late = (sets: SetInput[]) => ({ sets, before: 3 });
    expect(radar([...repeat(flat, 3), late([[88, 5, 9.5]])])).toMatchObject({
      status: 'consolidating',
      stalledSessionsCount: 3,
    });
    expect(radar([...repeat(flat, 3), late([[102.5, 5, 9]])]).status).toBe('progressing');
  });

  it('does not track timed exercises', () => {
    const report = radar(repeat([[0, 0]], 6), {}, 'Plank');
    expect(report.status).toBe('new');
    expect(report.recommendation).toContain('Not tracked');
  });
});

describe('bodyweight movements', () => {
  it('counts bodyweight as part of the load', () => {
    // +5 kg to +7.5 kg with two fewer reps is a step down for an 80 kg athlete
    const history = [[[5, 8, 9]], [[7.5, 6, 9]]] as SetInput[][];
    expect(radar(history, { bodyweightKg: 80 }, 'Pull Up').status).toBe('consolidating');
  });

  it('reads less assistance as a heavier load', () => {
    const history = [[[30, 8, 9]], [[25, 8, 9]]] as SetInput[][];
    expect(radar(history, {}, 'Pull Up (Assisted)')).toMatchObject({
      status: 'progressing',
      lastWin: 'load',
    });
    expect(radar([...history].reverse(), {}, 'Pull Up (Assisted)').status).toBe('consolidating');
  });

  it('tracks reps on unloaded exercises', () => {
    expect(radar([[[0, 15, 9]], [[0, 16, 9]]], {}, 'Crunch').status).toBe('progressing');
  });
});

describe('active window and ignored exercises', () => {
  it('marks exercises not performed in >90 days as dormant', () => {
    const sessions = [
      ...build(repeat([[40, 5]], 3), 'Old Overhead Press'),
      ...build([{ sets: [[120, 5]], day: 200 }], 'Squat (Barbell)'),
    ];
    const reports = analyzeExercisePlateaus(sessions);
    const old = reports.find((r) => r.exerciseName === 'Old Overhead Press')!;
    expect(old.isActive).toBe(false);
    expect(old.daysSinceLastPerformed).toBeGreaterThan(90);
    const squat = reports.find((r) => r.exerciseName === 'Squat (Barbell)')!;
    expect(squat).toMatchObject({ isActive: true, daysSinceLastPerformed: 0 });
  });

  it('marks exercises in the ignoredExercises list', () => {
    const history = repeat([[100, 5, 9]], 3);
    expect(radar(history, { ignoredExercises: ['Bench Press (Barbell)'] }).isIgnored).toBe(true);
    expect(radar(history).isIgnored).toBe(false);
  });
});
