import { isSameWeek, parseISO } from 'date-fns';
import { WorkoutSession } from '../types/workout';

/**
 * A session counts as a deload when its name or notes say so, or when it falls
 * in the deload week the athlete entered in settings.
 */
export function isDeloadSession(session: WorkoutSession, lastDeloadDate?: string): boolean {
  if (/deload/i.test(session.name) || /deload/i.test(session.notes ?? '')) return true;
  return (
    !!lastDeloadDate &&
    isSameWeek(session.startTime, parseISO(lastDeloadDate), { weekStartsOn: 1 })
  );
}
