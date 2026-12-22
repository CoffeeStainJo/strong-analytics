import { addDays, endOfMonth, format, parseISO, startOfWeek } from 'date-fns';
import { WorkoutSession } from '../types/workout';

export interface CalendarDay {
  /** YYYY-MM-DD */
  dateStr: string;
  dayOfMonth: number;
  /** False for the leading and trailing days that belong to a neighbouring month */
  inMonth: boolean;
}

/** Weeks covering a month (YYYY-MM), Monday to Sunday. */
export function buildMonthGrid(month: string): CalendarDay[][] {
  const first = parseISO(`${month}-01`);
  const last = endOfMonth(first);
  const weeks: CalendarDay[][] = [];

  for (let start = startOfWeek(first, { weekStartsOn: 1 }); start <= last; start = addDays(start, 7)) {
    weeks.push(
      Array.from({ length: 7 }, (_, i) => {
        const date = addDays(start, i);
        const dateStr = format(date, 'yyyy-MM-dd');
        return { dateStr, dayOfMonth: date.getDate(), inMonth: dateStr.startsWith(month) };
      })
    );
  }
  return weeks;
}

/** Groups sessions by the leading part of their date: 4 characters for year, 7 for month, 10 for day. */
export function groupSessionsByDate(
  sessions: WorkoutSession[],
  precision: 'year' | 'month' | 'day'
): Map<string, WorkoutSession[]> {
  const length = { year: 4, month: 7, day: 10 }[precision];
  const groups = new Map<string, WorkoutSession[]>();
  for (const session of sessions) {
    const key = session.dateStr.slice(0, length);
    const group = groups.get(key);
    if (group) group.push(session);
    else groups.set(key, [session]);
  }
  return groups;
}

const monthIndex = (month: string) => {
  const [year, m] = month.split('-').map(Number);
  return year * 12 + m;
};

/** The candidate month (YYYY-MM) closest to `target`, preferring the later one on a tie. */
export function nearestMonth(target: string, candidates: Iterable<string>): string | null {
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const month of candidates) {
    const distance = Math.abs(monthIndex(month) - monthIndex(target));
    if (distance < bestDistance || (distance === bestDistance && best !== null && month > best)) {
      best = month;
      bestDistance = distance;
    }
  }
  return best;
}
