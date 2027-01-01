/**
 * Training log written by the plan viewer ("Send to Coach"): the sessions the athlete added to
 * the calendar themselves, with their own notes, and the state of every session in the plan (done,
 * moved, edited, deleted). Each file holds the full current state of one plan, so importing it
 * replaces whatever an older file for that plan stored.
 */
import { readFileSync, statSync } from "fs";
import {
  emptyResult,
  type NormalizedActivity,
  type NormalizedSport,
  type ParseResult,
  type PlanSession,
} from "./types.js";

export const VIEWER_LOG_FORMAT = "hyrox-coach viewer log v1";

/** File name the viewer downloads; browsers append " (1)" etc. on repeats */
export const VIEWER_LOG_FILE = /^hyrox-coach-log-.*\.json$/i;

export interface ViewerLogWorkout {
  id: string;
  date: string; // YYYY-MM-DD
  sport: string; // plan sport: run, erg, stations, strength, hyrox, bike, race
  type?: string;
  name?: string;
  description?: string;
  humanReadable?: string;
  notes?: string;
  durationMinutes?: number;
  distanceMeters?: number;
  rpe?: number;
  completed?: boolean;
}

export interface ViewerLog {
  format: typeof VIEWER_LOG_FORMAT;
  planId: string;
  exportedAt: string; // ISO 8601
  workouts: ViewerLogWorkout[];
  /** State of the whole plan. Missing in files from older viewers. */
  sessions?: PlanSession[];
}

export function isViewerLog(head: string): boolean {
  return head.includes(VIEWER_LOG_FORMAT);
}

function toSport(w: ViewerLogWorkout): NormalizedSport {
  const text = `${w.name ?? ""} ${w.description ?? ""}`;
  switch (w.sport) {
    case "run":
      return "run";
    case "bike":
      return "bike";
    case "strength":
      return "strength";
    case "hyrox":
    case "race":
      return "hyrox";
    case "stations":
      return "hiit";
    case "erg":
      return /ski/i.test(text) ? "skierg" : "row";
    default:
      return "other";
  }
}

const positive = (n: unknown): number | undefined =>
  typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

function toPlanSession(s: Partial<PlanSession> | null): PlanSession | undefined {
  if (!nonEmpty(s?.id) || !DAY.test(s?.date ?? "") || !nonEmpty(s?.sport)) return undefined;
  return {
    id: s!.id!,
    date: s!.date!,
    plannedDate: DAY.test(s!.plannedDate ?? "") ? s!.plannedDate : undefined,
    sport: s!.sport!,
    type: nonEmpty(s!.type),
    name: nonEmpty(s!.name),
    durationMinutes: positive(s!.durationMinutes),
    distanceMeters: positive(s!.distanceMeters),
    completed: s!.completed === true,
    added: s!.added === true,
    deleted: s!.deleted === true,
    edits: s!.edits && typeof s!.edits === "object" ? s!.edits : undefined,
  };
}

export function parseViewerLog(text: string): ParseResult {
  const result = emptyResult();
  const log = JSON.parse(text) as Partial<ViewerLog>;
  if (log.format !== VIEWER_LOG_FORMAT || typeof log.planId !== "string" || !log.planId) {
    result.warnings.push("Not a hyrox-coach viewer log");
    return result;
  }

  // Everything this plan's viewer stored before is replaced by this file, so a session the
  // athlete deleted in the viewer disappears here too
  result.replace = [{ source: "manual", idPrefix: `${log.planId}/` }];

  // Older viewers do not send the plan; keep what is stored then
  if (Array.isArray(log.sessions)) {
    const sessions = log.sessions.map(toPlanSession).filter((s) => s !== undefined);
    const skipped = log.sessions.length - sessions.length;
    if (skipped) result.warnings.push(`Skipped ${skipped} unreadable plan session(s)`);
    result.plans = [{ planId: log.planId, exportedAt: log.exportedAt, sessions }];
  }

  for (const w of log.workouts ?? []) {
    if (!w?.id || !DAY.test(w.date ?? "")) {
      result.warnings.push(`Skipped viewer entry without id or date: ${JSON.stringify(w)}`);
      continue;
    }
    if (w.sport === "rest") continue;

    const minutes = positive(w.durationMinutes);
    const parts = [
      w.description?.trim(),
      w.humanReadable?.trim(),
      w.rpe ? `RPE ${w.rpe}` : undefined,
      w.notes?.trim() ? `Notiz: ${w.notes.trim()}` : undefined,
    ].filter(Boolean);

    const activity: NormalizedActivity = {
      source: "manual",
      externalId: `${log.planId}/${w.id}`,
      name: w.name?.trim() || "Workout",
      sport: toSport(w),
      sportType: `viewer:${w.sport}${w.type ? `/${w.type}` : ""}`,
      // Only the day is known. Noon UTC keeps it on the same calendar day in Europe and the US.
      startDate: `${w.date}T12:00:00.000Z`,
      elapsedTime: minutes ? Math.round(minutes * 60) : undefined,
      distance: positive(w.distanceMeters),
      isRace: w.sport === "race" || undefined,
      description: parts.length ? parts.join("\n\n") : undefined,
    };
    result.activities.push(activity);
  }
  return result;
}

/** Of several viewer logs, keep only the newest per plan (browsers keep every download) */
export function newestViewerLogs(paths: string[]): string[] {
  const newest = new Map<string, { path: string; at: number }>();
  for (const path of paths) {
    let planId: string | undefined;
    let at = NaN;
    try {
      const log = JSON.parse(readFileSync(path, "utf-8")) as Partial<ViewerLog>;
      if (log.format !== VIEWER_LOG_FORMAT || !log.planId) continue;
      planId = log.planId;
      at = Date.parse(log.exportedAt ?? "");
      if (!Number.isFinite(at)) at = statSync(path).mtimeMs;
    } catch {
      continue;
    }
    const current = newest.get(planId);
    if (!current || at > current.at) newest.set(planId, { path, at });
  }
  return [...newest.values()].map((v) => v.path);
}
