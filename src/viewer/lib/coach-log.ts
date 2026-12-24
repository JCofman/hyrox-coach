/**
 * "Send to Coach": the sessions the athlete added to the calendar and the state of the
 * whole plan, as a file that `hyrox-coach sync` reads (see src/import/viewer-log.ts for the
 * reading side).
 */
import type { PlanSession } from "../../import/types.js";
import type { TrainingPlan, Workout } from "../../schema/training-plan.js";
import type { PlanChanges } from "../stores/changes.js";

// Kept in step with VIEWER_LOG_FORMAT in src/import/viewer-log.ts
export const COACH_LOG_FORMAT = "hyrox-coach viewer log v1";

/** Local calendar day as YYYY-MM-DD */
export function localDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The fields the athlete really changed: saving the edit form stores all of them */
function changedFields(original: Workout, edited: Partial<Workout>): PlanSession["edits"] {
  const edits: NonNullable<PlanSession["edits"]> = {};
  for (const key of Object.keys(edited) as (keyof Workout)[]) {
    const from = original[key] || undefined;
    const to = edited[key] || undefined;
    if (JSON.stringify(from) !== JSON.stringify(to)) edits[key] = { from, to };
  }
  return Object.keys(edits).length ? edits : undefined;
}

/** Every session of the plan as it stands now, future ones included. Rest days are left out. */
export function buildPlanSessions(
  weeks: TrainingPlan["weeks"],
  changes: PlanChanges,
  completed: Record<string, boolean>
): PlanSession[] {
  const session = (id: string, date: string, w: Workout): PlanSession => ({
    id,
    date,
    sport: w.sport,
    type: w.type,
    name: w.name,
    durationMinutes: w.durationMinutes,
    distanceMeters: w.distanceMeters,
    completed: completed[id] ?? false,
  });

  const planned = (weeks ?? []).flatMap((week) =>
    (week.days ?? []).flatMap((day) =>
      (day.workouts ?? [])
        .filter((w) => w.sport !== "rest")
        .map((w) => ({
          ...session(w.id, changes.moved[w.id] || day.date, { ...w, ...changes.edited[w.id] }),
          plannedDate: day.date,
          deleted: changes.deleted.includes(w.id) || undefined,
          edits: changedFields(w, changes.edited[w.id] ?? {}),
        }))
    )
  );
  const added = Object.entries(changes.added)
    .filter(([, { workout }]) => workout.sport !== "rest")
    .map(([id, { date, workout }]) => ({ ...session(id, date, workout), added: true }));

  return [...planned, ...added].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * `workouts` holds added sessions up to and including today: those are training that happened.
 * Later ones are still plans and stay out until their day comes. `sessions` is the whole plan.
 */
export function buildCoachLog(
  plan: { id: string; weeks: TrainingPlan["weeks"] },
  changes: PlanChanges,
  completed: Record<string, boolean>,
  now = new Date()
) {
  const today = localDay(now);
  const workouts = Object.entries(changes.added)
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

  return {
    format: COACH_LOG_FORMAT,
    planId: plan.id,
    exportedAt: now.toISOString(),
    workouts,
    sessions: buildPlanSessions(plan.weeks, changes, completed),
  };
}

export function coachLogFileName(planId: string): string {
  return `hyrox-coach-log-${planId.replace(/[^a-z0-9-]+/gi, "-")}.json`;
}
