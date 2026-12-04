/**
 * "Send to Coach": the sessions the athlete added to the calendar, as a file that
 * `hyrox-coach sync` reads (see src/import/viewer-log.ts for the reading side).
 */
import type { Workout } from "../../schema/training-plan.js";

// Kept in step with VIEWER_LOG_FORMAT in src/import/viewer-log.ts
export const COACH_LOG_FORMAT = "hyrox-coach viewer log v1";

export interface AddedWorkouts {
  [id: string]: { date: string; workout: Workout };
}

/** Local calendar day as YYYY-MM-DD */
export function localDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Added sessions up to and including today: those are training that happened. Later ones are
 * still plans and stay out until their day comes.
 */
export function buildCoachLog(
  planId: string,
  added: AddedWorkouts,
  completed: Record<string, boolean>,
  now = new Date()
) {
  const today = localDay(now);
  const workouts = Object.entries(added)
    .filter(([, { date, workout }]) => date <= today && workout.sport !== "rest")
    .sort(([, a], [, b]) => a.date.localeCompare(b.date))
    .map(([id, { date, workout }]) => ({
      id,
      date,
      sport: workout.sport,
      type: workout.type,
      name: workout.name,
      description: workout.description || undefined,
      humanReadable: workout.humanReadable || undefined,
      notes: workout.notes || undefined,
      durationMinutes: workout.actualDuration ?? workout.durationMinutes,
      distanceMeters: workout.actualDistance ?? workout.distanceMeters,
      rpe: workout.rpe,
      completed: completed[id] ?? workout.completed ?? false,
    }));

  return { format: COACH_LOG_FORMAT, planId, exportedAt: now.toISOString(), workouts };
}

export function coachLogFileName(planId: string): string {
  return `hyrox-coach-log-${planId.replace(/[^a-z0-9-]+/gi, "-")}.json`;
}
