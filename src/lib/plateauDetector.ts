import { differenceInCalendarDays, differenceInDays } from 'date-fns';
import {
  ExercisePlateauReport,
  PlateauStatus,
  ProgressWin,
  WorkoutExercise,
  WorkoutSession,
} from '../types/workout';
import { isDeloadSession } from './deload';
import { estimateMax } from './metrics';
import { isWorkingSet } from './records';

/**
 * Tuning constants for the radar. The reasoning behind each value is in
 * docs/adr/0003-low-noise-plateau-radar.md.
 */
export const RADAR_RULES = {
  /** Sets logged below this RPE are not used to judge strength */
  effortFloorRpe: 7,
  /** A win may cost at most this much extra RPE */
  rpeTolerance: 0.5,
  totalRepsWin: 2,
  efficiencyRpeDrop: 1,
  e1rmWinPct: 1.5,

  /** Sessions without a win before an exercise is plateaued (warning: one fewer) */
  plateauSessions: 5,
  plateauDays: 21,
  plateauRpe: 8.5,
  warningDays: 14,
  warningRpe: 8,

  /** Sessions in the rolling baseline */
  baselineSessions: 3,
  regressionPct: 5,
  regressionSessions: 2,
  /** A drop this large at `crashRpe` or above is flagged after one session */
  crashPct: 10,
  crashRpe: 9,

  /** Slots later than usual in the workout before a session is set aside */
  altOrderSlots: 2,
  /** Stand-in for bodyweight movements when the athlete has not entered theirs */
  fallbackBodyweightKg: 75,
} as const;

export interface PlateauDetectionOptions {
  /** Sessions without a win before an exercise is plateaued (default: 5) */
  thresholdSessions?: number;
  activeWindowDays?: number; // default: 90 days (3 months)
  ignoredExercises?: string[];
  /** Counted as part of the load on bodyweight movements */
  bodyweightKg?: number;
  /** Any day in the last deload week; that week is left out of the analysis */
  lastDeloadDate?: string;
}

interface Occurrence {
  session: WorkoutSession;
  exercise: WorkoutExercise;
  /** Zero-based slot of the exercise within its session */
  position: number;
}

/** What one session says about the strength of one exercise. */
interface Performance {
  date: Date;
  /** Top hard set: heaviest load, then most reps. Load includes bodyweight where relevant. */
  load: number;
  reps: number;
  topRpe: number | null;
  /** The top set's weight as logged, for display */
  loggedWeight: number;
  /** Best e1RM of the session, ignoring RPE */
  rawMax: number;
  /** Best RPE-adjusted e1RM, or null when no hard set has an RPE */
  adjustedMax: number | null;
  /** All working sets, heaviest first */
  sets: { load: number; reps: number }[];
  totalReps: number;
  avgRpe: number | null;
}

const BODYWEIGHT_MOVEMENT =
  /\b(?:pull|chin|push|muscle)[ -]?ups?\b|\bdips?\b|\bsplit squats?\b|\binverted rows?\b|\(bodyweight\)/i;

const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;
const sameLoad = (a: number, b: number) => Math.abs(a - b) < 0.01;

/** Returns how a logged weight translates into the load actually moved. */
function loadResolver(
  exerciseName: string,
  occurrences: Occurrence[],
  bodyweightKg: number
): { isBodyweight: boolean; toLoad: (weight: number) => number } {
  const neverLoaded = occurrences.every((o) =>
    o.exercise.sets.every((s) => !isWorkingSet(s) || s.weight === 0)
  );
  const isBodyweight =
    neverLoaded || (BODYWEIGHT_MOVEMENT.test(exerciseName) && !/machine/i.test(exerciseName));

  if (!isBodyweight) return { isBodyweight, toLoad: (weight) => weight };
  // On assisted variants the logged weight is help, not resistance
  const sign = /assisted/i.test(exerciseName) ? -1 : 1;
  return {
    isBodyweight,
    toLoad: (weight) => Math.max(0, bodyweightKg + sign * Math.abs(weight)),
  };
}

/** Summarises a session, or returns null when it has no hard set to judge. */
function summarise(
  { session, exercise }: Occurrence,
  toLoad: (weight: number) => number
): Performance | null {
  const working = exercise.sets
    .filter((s) => isWorkingSet(s) && s.reps > 0)
    .map((s) => ({
      weight: s.weight,
      load: toLoad(s.weight),
      reps: s.reps,
      // A set marked as failure is RPE 10 by definition
      rpe: s.rpe && s.rpe > 0 ? s.rpe : s.type === 'failure' ? 10 : null,
    }));
  const hard = working.filter(
    (s) => s.load > 0 && (s.rpe === null || s.rpe >= RADAR_RULES.effortFloorRpe)
  );
  if (hard.length === 0) return null;

  // Between equal top sets, the hardest one tells how close to the limit it was
  const top = hard.reduce((best, s) => {
    if (s.load !== best.load) return s.load > best.load ? s : best;
    if (s.reps !== best.reps) return s.reps > best.reps ? s : best;
    return (s.rpe ?? 0) > (best.rpe ?? 0) ? s : best;
  });
  const adjusted = hard.filter((s) => s.rpe !== null).map((s) => estimateMax(s.load, s.reps, s.rpe));
  const rpes = working.flatMap((s) => (s.rpe === null ? [] : [s.rpe]));

  return {
    date: session.startTime,
    load: top.load,
    reps: top.reps,
    topRpe: top.rpe,
    loggedWeight: top.weight,
    rawMax: Math.max(...hard.map((s) => estimateMax(s.load, s.reps))),
    adjustedMax: adjusted.length > 0 ? Math.max(...adjusted) : null,
    sets: working
      .map(({ load, reps }) => ({ load, reps }))
      .sort((a, b) => b.load - a.load || b.reps - a.reps),
    totalReps: working.reduce((sum, s) => sum + s.reps, 0),
    avgRpe: rpes.length > 0 ? mean(rpes) : null,
  };
}

/**
 * e1RM of each performance on a common footing: RPE-adjusted only if every one
 * of them has an RPE, otherwise a missing RPE would look like a drop in strength.
 */
function comparableMaxes(performances: Performance[]): number[] {
  const useRpe = performances.every((p) => p.adjustedMax !== null);
  return performances.map((p) => (useRpe ? p.adjustedMax! : p.rawMax));
}

/** True unless both RPEs are known and the effort rose beyond the tolerance. */
const effortHeld = (current: number | null, previous: number | null) =>
  current === null || previous === null || current - previous <= RADAR_RULES.rpeTolerance;

/**
 * The five progression checks. Direct checks compare with the previous session,
 * but a result already matched in the last three sessions at similar effort is
 * a rebound from an off day rather than a win.
 */
function findWin(current: Performance, recent: Performance[]): ProgressWin | null {
  const previous = recent[recent.length - 1];
  const topEffortHeld = effortHeld(current.topRpe, previous.topRpe);

  const topSetIsNew = !recent.some(
    (p) =>
      p.load >= current.load - 0.01 &&
      p.reps >= current.reps &&
      effortHeld(p.topRpe, current.topRpe)
  );
  if (topEffortHeld && topSetIsNew) {
    const heavier = current.load > previous.load + 0.01;
    if (heavier && current.reps >= previous.reps) return 'load';
    if (sameLoad(current.load, previous.load) && current.reps > previous.reps) return 'reps';
  }

  const sameLayout = (p: Performance) =>
    p.sets.length === current.sets.length &&
    p.sets.every((s, i) => sameLoad(s.load, current.sets[i].load));
  if (
    sameLayout(previous) &&
    current.totalReps - previous.totalReps >= RADAR_RULES.totalRepsWin &&
    effortHeld(current.avgRpe, previous.avgRpe) &&
    !recent.some(
      (p) =>
        sameLayout(p) &&
        p.totalReps >= current.totalReps &&
        effortHeld(p.avgRpe, current.avgRpe)
    )
  ) {
    return 'total-reps';
  }

  const sameWork = (p: Performance) =>
    sameLayout(p) && p.sets.every((s, i) => s.reps === current.sets[i].reps);
  if (
    sameWork(previous) &&
    current.avgRpe !== null &&
    previous.avgRpe !== null &&
    previous.avgRpe - current.avgRpe >= RADAR_RULES.efficiencyRpeDrop &&
    !recent.some((p) => sameWork(p) && effortHeld(p.avgRpe, current.avgRpe))
  ) {
    return 'efficiency';
  }

  const bracketChanged =
    !sameLoad(current.load, previous.load) || current.reps !== previous.reps;
  if (bracketChanged && topEffortHeld) {
    const [now, ...before] = comparableMaxes([current, ...recent]);
    if (now >= Math.max(...before) * (1 + RADAR_RULES.e1rmWinPct / 100)) return 'e1rm';
  }

  return null;
}

/** Drop against the rolling baseline, as a positive percentage. */
function measureDrop(current: Performance, baseline: Performance[]) {
  const [now, ...before] = comparableMaxes([current, ...baseline]);
  const reference = mean(before);
  const dropPct = ((reference - now) / reference) * 100;

  const baselineRpes = baseline.flatMap((p) => (p.topRpe === null ? [] : [p.topRpe]));
  const effortNotLower =
    current.topRpe !== null && baselineRpes.length === baseline.length
      ? // RPE is logged in half steps, so "equal" means within a quarter of the average
        current.topRpe >= mean(baselineRpes) - 0.25
      : // Without RPE, a lighter load may simply be a planned easy day
        current.load >= mean(baseline.map((p) => p.load)) - 0.01;

  return { dropPct, effortNotLower };
}

interface Assessment {
  status: PlateauStatus;
  win: ProgressWin | null;
  /** Evaluated sessions since the last win, counting the winning session itself */
  sessionsAtLevel: number;
  daysAtLevel: number;
  effortKnown: boolean;
  dropPct: number;
  latest: Performance | null;
}

/** Walks an exercise's history in order and returns the state after its last session. */
function assess(
  occurrences: Occurrence[],
  toLoad: (weight: number) => number,
  plateauSessions: number,
  lastDeloadDate?: string
): Assessment {
  const evaluated: Performance[] = [];
  const positions: number[] = [];
  let levelStart = 0;
  let dropStreak = 0;
  let win: ProgressWin | null = null;
  let regressing = false;
  let dropPct = 0;

  for (const occurrence of occurrences) {
    if (isDeloadSession(occurrence.session, lastDeloadDate)) continue;

    const recentPositions = positions.slice(-5).sort((a, b) => a - b);
    const usualPosition = recentPositions[Math.floor((recentPositions.length - 1) / 2)];
    const isAltOrder =
      recentPositions.length >= 3 &&
      occurrence.position >= usualPosition + RADAR_RULES.altOrderSlots;
    positions.push(occurrence.position);

    const current = summarise(occurrence, toLoad);
    if (!current) continue;
    if (evaluated.length === 0) {
      evaluated.push(current);
      continue;
    }

    const sessionWin = findWin(current, evaluated.slice(-RADAR_RULES.baselineSessions));
    // A win while pre-fatigued is still a win; anything less says little
    if (isAltOrder && !sessionWin) continue;
    win = sessionWin;

    // Keep the baseline from before a drop, or the drop would lower its own bar.
    // Once the lower level fills a whole baseline, it is the new normal.
    const held = dropStreak < RADAR_RULES.baselineSessions ? dropStreak : 0;
    const baseline = evaluated
      .slice(0, evaluated.length - held)
      .slice(-RADAR_RULES.baselineSessions);

    regressing = false;
    dropPct = 0;
    if (win) {
      dropStreak = 0;
      levelStart = evaluated.length;
    } else if (baseline.length === RADAR_RULES.baselineSessions) {
      const drop = measureDrop(current, baseline);
      dropPct = drop.dropPct;
      dropStreak =
        drop.effortNotLower && dropPct >= RADAR_RULES.regressionPct ? dropStreak + 1 : 0;
      const crashed =
        dropPct >= RADAR_RULES.crashPct && (current.topRpe ?? 0) >= RADAR_RULES.crashRpe;
      regressing = crashed || dropStreak >= RADAR_RULES.regressionSessions;
    }
    evaluated.push(current);
  }

  const latest = evaluated[evaluated.length - 1] ?? null;
  // One off day or light day neither clears a plateau nor tips an exercise into one
  const isolatedDrop = !regressing && dropPct >= RADAR_RULES.regressionPct;
  const level = evaluated.slice(levelStart, isolatedDrop ? -1 : undefined);
  const daysAtLevel =
    level.length > 0 ? differenceInCalendarDays(level[level.length - 1].date, level[0].date) : 0;
  const rpes = level.flatMap((p) => (p.topRpe === null ? [] : [p.topRpe]));
  const effortKnown = rpes.length > 0 && rpes.length >= level.length / 2;
  const avgTopRpe = effortKnown ? mean(rpes) : null;

  let status: PlateauStatus = 'consolidating';
  if (evaluated.length < 2) {
    status = 'new';
  } else if (win) {
    status = 'progressing';
  } else if (regressing) {
    status = 'regressing';
  } else if (
    level.length >= plateauSessions &&
    daysAtLevel >= RADAR_RULES.plateauDays &&
    avgTopRpe !== null &&
    avgTopRpe >= RADAR_RULES.plateauRpe
  ) {
    status = 'plateaued';
  } else if (
    level.length >= plateauSessions - 1 &&
    daysAtLevel >= RADAR_RULES.warningDays &&
    // Unknown effort is worth a heads-up, but not a verdict
    (avgTopRpe === null || avgTopRpe >= RADAR_RULES.warningRpe)
  ) {
    status = 'warning';
  }

  return {
    status,
    win,
    sessionsAtLevel: level.length,
    daysAtLevel,
    effortKnown,
    dropPct,
    latest,
  };
}

const WIN_TEXT: Record<ProgressWin, string> = {
  reps: 'more reps on your top set',
  load: 'a heavier top set at the same reps or more',
  'total-reps': 'more total reps at the same weight',
  efficiency: 'the same work at a lower RPE',
  e1rm: 'a higher estimated max',
};

function describe(result: Assessment, isBodyweight: boolean, occurrences: number): string {
  const { latest, sessionsAtLevel, daysAtLevel } = result;
  if (!latest) {
    return 'Not tracked for plateaus: no logged sets with reps at RPE 7 or higher.';
  }

  const topSet =
    latest.loggedWeight > 0
      ? `${latest.loggedWeight} kg × ${latest.reps}`
      : `${latest.reps} reps at bodyweight`;

  switch (result.status) {
    case 'new':
      return occurrences > 1
        ? 'Only one session is hard enough to compare so far. Deloads and sets below RPE 7 are left out.'
        : 'Baseline established. Log another session to start tracking progression.';
    case 'progressing':
      return `Progressing: ${WIN_TEXT[result.win!]} last session. Keep going.`;
    case 'regressing':
      return `Down ${result.dropPct.toFixed(1)}% from your recent average without an easier effort, which points to local fatigue. Cut 1–2 working sets or take a deload for this muscle group.`;
    case 'plateaued': {
      const reset = isBodyweight
        ? 'take a lighter week and rebuild'
        : `drop to about ${Math.round(latest.loggedWeight * 0.9 * 2) / 2} kg and rebuild`;
      return `No progress in ${sessionsAtLevel} hard sessions over ${daysAtLevel} days, last top set ${topSet}. Options: 1) ${reset}, 2) switch rep bracket (e.g. from 5 reps to 8–10), or 3) swap in a variation for 3 weeks.`;
    }
    case 'warning':
      return `No progress in ${sessionsAtLevel} sessions over ${daysAtLevel} days. No change needed yet; aim for one more rep or a little more weight next time.${
        result.effortKnown ? '' : ' Log RPE on your top sets to confirm whether this is a real plateau.'
      }`;
    default:
      return result.dropPct >= RADAR_RULES.regressionPct
        ? `Down ${result.dropPct.toFixed(1)}% last session. A single lighter or off day is normal, so nothing to change.`
        : `Consolidating around ${topSet}. This is normal between jumps, so keep the plan.`;
  }
}

export function analyzeExercisePlateaus(
  sessions: WorkoutSession[],
  options: PlateauDetectionOptions = {}
): ExercisePlateauReport[] {
  const plateauSessions = options.thresholdSessions ?? RADAR_RULES.plateauSessions;
  const activeWindowDays = options.activeWindowDays ?? 90;
  const ignoredSet = new Set(options.ignoredExercises || []);
  const bodyweightKg = options.bodyweightKg ?? RADAR_RULES.fallbackBodyweightKg;

  const latestWorkoutDate =
    sessions.length > 0 ? sessions[sessions.length - 1].startTime : new Date();

  const occurrencesByExercise = new Map<string, Occurrence[]>();
  const chronological = [...sessions].sort(
    (a, b) => a.startTime.getTime() - b.startTime.getTime()
  );
  for (const session of chronological) {
    session.exercises.forEach((exercise, position) => {
      const list = occurrencesByExercise.get(exercise.name) ?? [];
      list.push({ session, exercise, position });
      occurrencesByExercise.set(exercise.name, list);
    });
  }

  const reports: ExercisePlateauReport[] = [];

  for (const [exerciseName, occurrences] of occurrencesByExercise) {
    const last = occurrences[occurrences.length - 1];
    const daysSinceLastPerformed = Math.max(
      0,
      differenceInDays(latestWorkoutDate, last.session.startTime)
    );
    const isActive = daysSinceLastPerformed <= activeWindowDays;

    const { isBodyweight, toLoad } = loadResolver(exerciseName, occurrences, bodyweightKg);
    const result = assess(occurrences, toLoad, plateauSessions, options.lastDeloadDate);
    const recommendation = describe(result, isBodyweight, occurrences.length);

    reports.push({
      exerciseName,
      status: result.status,
      stalledSessionsCount: result.status === 'progressing' ? 0 : result.sessionsAtLevel,
      daysWithoutProgress: result.daysAtLevel,
      lastWin: result.win,
      currentE1RM: last.exercise.peakE1RM,
      peakHistoricalE1RM: Math.max(...occurrences.map((o) => o.exercise.peakE1RM)),
      lastSessionDate: last.session.startTime,
      lastTopWeight: last.exercise.topWeight,
      lastTopReps: last.exercise.topReps,
      isActive,
      daysSinceLastPerformed,
      isIgnored: ignoredSet.has(exerciseName),
      recommendation: isActive
        ? recommendation
        : `Dormant: not performed in the last ${daysSinceLastPerformed} days. ${recommendation}`,
      historySummary: occurrences.map(({ session, exercise }) => ({
        date: session.dateStr,
        e1RM: exercise.peakE1RM,
        weight: exercise.topWeight,
        reps: exercise.topReps,
      })),
    });
  }

  // Non-ignored first, then active, then by how much attention they need
  const statusWeight: Record<PlateauStatus, number> = {
    plateaued: 0,
    regressing: 1,
    warning: 2,
    consolidating: 3,
    progressing: 4,
    new: 5,
  };

  reports.sort((a, b) => {
    if (a.isIgnored !== b.isIgnored) {
      return a.isIgnored ? 1 : -1;
    }
    if (a.isActive !== b.isActive) {
      return a.isActive ? -1 : 1;
    }
    return statusWeight[a.status] - statusWeight[b.status];
  });

  return reports;
}

/** Stalls and regressions that call for a change. Warnings are only a heads-up. */
export const needsIntervention = (report: ExercisePlateauReport) =>
  report.status === 'plateaued' || report.status === 'regressing';
