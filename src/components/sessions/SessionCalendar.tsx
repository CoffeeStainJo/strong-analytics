import React, { useEffect, useMemo, useRef, useState } from 'react';
import { addMonths, format, parseISO } from 'date-fns';
import { ChevronLeft, ChevronRight, Trophy } from 'lucide-react';
import { WorkoutSession } from '../../types/workout';
import { RecordEvent } from '../../lib/records';
import { buildMonthGrid, groupSessionsByDate, nearestMonth } from '../../lib/calendar';
import { Button, Card, cn } from '../ui/primitives';
import { SessionCard } from './SessionCard';

interface SessionCalendarProps {
  /** Full history, oldest first. Sets how far back the calendar reaches. */
  sessions: WorkoutSession[];
  /** Sessions matching the current filters, newest first. Only these are marked. */
  filtered: WorkoutSession[];
  recordsBySession?: Map<string, RecordEvent[]>;
  onSelectExercise?: (exerciseName: string) => void;
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = Array.from({ length: 12 }, (_, i) => ({
  number: String(i + 1).padStart(2, '0'),
  label: format(new Date(2000, i, 1), 'MMM'),
}));

const monthLabel = (month: string) => format(parseISO(`${month}-01`), 'MMMM yyyy');
const plural = (count: number) => `${count} ${count === 1 ? 'session' : 'sessions'}`;

export const SessionCalendar: React.FC<SessionCalendarProps> = ({
  sessions,
  filtered,
  recordsBySession,
  onSelectExercise,
}) => {
  const firstMonth = sessions[0].dateStr.slice(0, 7);
  const lastMonth = sessions[sessions.length - 1].dateStr.slice(0, 7);

  const [month, setMonth] = useState(() => (filtered[0]?.dateStr ?? lastMonth).slice(0, 7));
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const detailsRef = useRef<HTMLDivElement>(null);

  const byDay = useMemo(() => groupSessionsByDate(filtered, 'day'), [filtered]);
  const byMonth = useMemo(() => groupSessionsByDate(filtered, 'month'), [filtered]);
  const byYear = useMemo(() => groupSessionsByDate(filtered, 'year'), [filtered]);
  const grid = useMemo(() => buildMonthGrid(month), [month]);

  const year = month.slice(0, 4);
  const years = useMemo(() => {
    const first = Number(firstMonth.slice(0, 4));
    const last = Number(lastMonth.slice(0, 4));
    return Array.from({ length: last - first + 1 }, (_, i) => String(last - i));
  }, [firstMonth, lastMonth]);

  // A filter change can hide the selected day; fall back to the whole month
  const activeDay = selectedDay && byDay.has(selectedDay) ? selectedDay : null;
  const monthSessions = byMonth.get(month) ?? [];
  const shown = activeDay ? byDay.get(activeDay)! : monthSessions;
  const nearest = monthSessions.length === 0 ? nearestMonth(month, byMonth.keys()) : null;

  // Bring the picked session into view without scrolling the calendar away
  useEffect(() => {
    if (selectedDay) detailsRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedDay]);

  const showMonth = (next: string) => {
    setMonth(next);
    setSelectedDay(null);
  };

  const showYear = (next: string) => {
    const inYear = [...byMonth.keys()].filter((m) => m.startsWith(next));
    const sameMonth = `${next}-${month.slice(5)}`;
    showMonth(nearestMonth(sameMonth, inYear) ?? sameMonth);
  };

  const stepMonth = (delta: number) =>
    showMonth(format(addMonths(parseISO(`${month}-01`), delta), 'yyyy-MM'));

  const today = format(new Date(), 'yyyy-MM-dd');

  return (
    <div className="space-y-4">
      <Card className="p-3 sm:p-5">
        <div className="flex gap-1 overflow-x-auto pb-1" role="group" aria-label="Year">
          {years.map((y) => (
            <button
              key={y}
              type="button"
              aria-pressed={y === year}
              onClick={() => showYear(y)}
              className={cn(
                'shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium tabular-nums transition-colors',
                y === year ? 'bg-raised text-fg' : 'text-muted hover:text-fg'
              )}
            >
              {y}
              <span className="ml-1.5 text-xs font-normal text-muted">
                {byYear.get(y)?.length ?? 0}
              </span>
            </button>
          ))}
        </div>

        <div className="mt-2 grid grid-cols-6 gap-1 sm:grid-cols-12" role="group" aria-label="Month">
          {MONTHS.map(({ number, label }) => {
            const key = `${year}-${number}`;
            const count = byMonth.get(key)?.length ?? 0;
            return (
              <button
                key={key}
                type="button"
                disabled={count === 0 && key !== month}
                aria-pressed={key === month}
                aria-label={`${monthLabel(key)}, ${plural(count)}`}
                onClick={() => showMonth(key)}
                className={cn(
                  'rounded-lg py-1.5 text-center transition-colors disabled:opacity-40',
                  key === month ? 'bg-accent text-accent-fg' : 'text-fg enabled:hover:bg-raised'
                )}
              >
                <span className="block text-[13px] font-medium">{label}</span>
                <span
                  className={cn(
                    'block text-[11px] tabular-nums',
                    key === month ? 'text-accent-fg/80' : 'text-muted'
                  )}
                >
                  {count || '–'}
                </span>
              </button>
            );
          })}
        </div>

        <div className="mt-4 flex items-center justify-between border-t border-line pt-4">
          <h3 className="text-[15px] font-semibold tracking-tight text-fg" aria-live="polite">
            {monthLabel(month)}
          </h3>
          <div className="flex gap-1">
            <Button
              variant="ghost"
              size="sm"
              aria-label="Previous month"
              disabled={month <= firstMonth}
              onClick={() => stepMonth(-1)}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Next month"
              disabled={month >= lastMonth}
              onClick={() => stepMonth(1)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div className="mt-2 grid grid-cols-7 gap-1 sm:gap-1.5">
          {WEEKDAYS.map((day) => (
            <div key={day} className="pb-1 text-center text-[11px] font-medium text-muted">
              {day}
            </div>
          ))}

          {grid.flat().map(({ dateStr, dayOfMonth, inMonth }) => {
            if (!inMonth) return <div key={dateStr} />;

            const daySessions = byDay.get(dateStr);
            const dayNumber = (
              <span
                className={cn(
                  'block text-[13px] tabular-nums',
                  daySessions ? 'font-semibold text-fg' : 'text-muted',
                  dateStr === today && 'underline decoration-2 underline-offset-4'
                )}
              >
                {dayOfMonth}
              </span>
            );

            if (!daySessions) {
              return (
                <div key={dateStr} className="h-12 rounded-lg border border-transparent p-1.5 sm:h-[68px] sm:p-2">
                  {dayNumber}
                </div>
              );
            }

            const names = daySessions.map((s) => s.name).join(', ');
            const exercises = daySessions.flatMap((s) => s.exercises.map((e) => e.name));
            const hasRecord = daySessions.some((s) => recordsBySession?.has(s.id));
            const isSelected = dateStr === activeDay;

            return (
              <button
                key={dateStr}
                type="button"
                aria-pressed={isSelected}
                aria-label={`${format(parseISO(dateStr), 'EEEE, MMMM d')}: ${names}${hasRecord ? ', with records' : ''}`}
                title={`${names}\n${exercises.join(' · ')}`}
                onClick={() => setSelectedDay(isSelected ? null : dateStr)}
                className={cn(
                  'flex h-12 min-w-0 flex-col rounded-lg border p-1.5 text-left transition-colors sm:h-[68px] sm:p-2',
                  isSelected
                    ? 'border-accent bg-accent/30'
                    : 'border-transparent bg-accent/15 hover:bg-accent/25'
                )}
              >
                <span className="flex w-full items-center justify-between">
                  {dayNumber}
                  <span className="flex items-center gap-1">
                    {daySessions.length > 1 && (
                      <span className="hidden text-[11px] font-medium text-muted sm:inline">
                        ×{daySessions.length}
                      </span>
                    )}
                    {hasRecord && <Trophy className="h-3 w-3 text-good" />}
                  </span>
                </span>
                <span className="mt-auto hidden w-full truncate text-[11px] font-medium leading-4 text-fg sm:block">
                  {names}
                </span>
                <span className="hidden w-full truncate text-[11px] leading-4 text-muted sm:block">
                  {exercises.join(', ')}
                </span>
              </button>
            );
          })}
        </div>

        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          <span className="flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-[3px] bg-accent/25" /> Workout
          </span>
          <span className="flex items-center gap-1.5">
            <Trophy className="h-3 w-3 text-good" /> Record set
          </span>
        </div>
      </Card>

      <div className="relative space-y-2.5">
        {/* Reaches past the card header so the start of the session is scrolled in too */}
        <div ref={detailsRef} className="pointer-events-none absolute inset-x-0 top-0 h-64" />

        <div className="flex min-h-8 items-center justify-between gap-3 text-[13px] text-muted">
          <p>
            {activeDay
              ? format(parseISO(activeDay), 'EEEE, MMMM d, yyyy')
              : `${plural(shown.length)} in ${monthLabel(month)}`}
          </p>
          {activeDay && (
            <Button variant="ghost" size="sm" onClick={() => setSelectedDay(null)}>
              Show whole month
            </Button>
          )}
          {nearest && (
            <Button size="sm" onClick={() => showMonth(nearest)}>
              Go to {monthLabel(nearest)}
            </Button>
          )}
        </div>

        {shown.map((session) => (
          <SessionCard
            key={`${session.id}-${activeDay ? 'day' : 'month'}`}
            session={session}
            records={recordsBySession?.get(session.id)}
            onSelectExercise={onSelectExercise}
            defaultExpanded={activeDay !== null}
          />
        ))}
      </div>
    </div>
  );
};
