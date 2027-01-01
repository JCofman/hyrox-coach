import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  isViewerLog,
  newestViewerLogs,
  parseViewerLog,
  VIEWER_LOG_FORMAT,
} from "../../src/import/viewer-log.js";
import {
  buildCoachLog,
  COACH_LOG_FORMAT,
  coachLogFileName,
} from "../../src/viewer/lib/coach-log.js";
import type { TrainingPlan, Workout } from "../../src/schema/training-plan.js";
import type { PlanChanges } from "../../src/viewer/stores/changes.js";

const workout = (over: Partial<Workout>): Workout => ({
  id: "x",
  sport: "stations",
  type: "intervals",
  name: "AMRAP",
  description: "CrossFit style",
  completed: false,
  ...over,
});

const added = {
  "user-1": { date: "2026-12-01", workout: workout({ durationMinutes: 45, notes: "war geil" }) },
  "user-2": {
    date: "2026-12-03",
    workout: workout({ sport: "erg", name: "SkiErg 5x500", durationMinutes: 30 }),
  },
  "user-3": { date: "2026-12-10", workout: workout({ sport: "run", name: "future" }) },
};
const changes = (over: Partial<PlanChanges> = {}): PlanChanges => ({
  moved: {},
  edited: {},
  deleted: [],
  added: {},
  ...over,
});
const plan = (id: string, weeks: unknown[] = []) => ({ id, weeks: weeks as TrainingPlan["weeks"] });
const now = new Date("2026-12-04T10:00:00");

describe("viewer coach log", () => {
  it("viewer and importer agree on the format name", () => {
    expect(COACH_LOG_FORMAT).toBe(VIEWER_LOG_FORMAT);
  });

  it("exports added sessions up to today only, oldest first", () => {
    const log = buildCoachLog(plan("plan-a"), changes({ added }), { "user-1": true }, now);
    expect(log.workouts.map((w) => w.id)).toEqual(["user-1", "user-2"]);
    expect(log.workouts[0].completed).toBe(true);
    expect(log.workouts[1].completed).toBe(false);
  });

  it("round-trips into manual activities", () => {
    const text = JSON.stringify(buildCoachLog(plan("plan-a"), changes({ added }), {}, now));
    expect(isViewerLog(text.slice(0, 400))).toBe(true);

    const parsed = parseViewerLog(text);
    expect(parsed.replace).toEqual([{ source: "manual", idPrefix: "plan-a/" }]);
    expect(parsed.activities).toHaveLength(2);

    const [amrap, ski] = parsed.activities;
    expect(amrap).toMatchObject({
      source: "manual",
      externalId: "plan-a/user-1",
      name: "AMRAP",
      sport: "hiit",
      startDate: "2026-12-01T12:00:00.000Z",
      elapsedTime: 2700,
    });
    expect(amrap.description).toContain("CrossFit style");
    expect(amrap.description).toContain("Notiz: war geil");
    expect(ski.sport).toBe("skierg");
  });

  it("an empty log still replaces what the plan stored before", () => {
    const parsed = parseViewerLog(
      JSON.stringify(buildCoachLog(plan("plan-a"), changes(), {}, now))
    );
    expect(parsed.activities).toHaveLength(0);
    expect(parsed.replace).toHaveLength(1);
  });

  it("sends the state of every plan session", () => {
    const weeks = [
      {
        days: [
          {
            date: "2026-12-01",
            workouts: [
              workout({ id: "done", name: "Easy", durationMinutes: 40 }),
              workout({ id: "rest", sport: "rest" }),
            ],
          },
          { date: "2026-12-02", workouts: [workout({ id: "moved", durationMinutes: 60 })] },
          { date: "2026-12-03", workouts: [workout({ id: "gone" })] },
        ],
      },
    ];
    const log = buildCoachLog(
      plan("plan-a", weeks),
      changes({
        added,
        moved: { moved: "2026-12-05" },
        edited: { moved: { name: "AMRAP", durationMinutes: 30, humanReadable: "" } },
        deleted: ["gone"],
      }),
      { done: true },
      now
    );
    const [progress] = parseViewerLog(JSON.stringify(log)).plans!;
    const byId = Object.fromEntries(progress.sessions.map((s) => [s.id, s]));

    expect(progress.planId).toBe("plan-a");
    // Rest days stay out, future added sessions are in
    expect(Object.keys(byId).sort()).toEqual(
      ["done", "gone", "moved", "user-1", "user-2", "user-3"].sort()
    );
    expect(byId.done).toMatchObject({ completed: true, date: "2026-12-01", deleted: false });
    expect(byId.done.edits).toBeUndefined();
    expect(byId.moved).toMatchObject({
      completed: false,
      date: "2026-12-05",
      plannedDate: "2026-12-02",
      durationMinutes: 30,
      // Only what differs from the plan, although the form saves every field
      edits: { durationMinutes: { from: 60, to: 30 } },
    });
    expect(byId.gone.deleted).toBe(true);
    expect(byId["user-1"]).toMatchObject({ added: true, plannedDate: undefined });
  });

  it("leaves stored plan progress alone when an older viewer wrote the file", () => {
    const { sessions: _sessions, ...old } = buildCoachLog(plan("plan-a"), changes(), {}, now);
    expect(parseViewerLog(JSON.stringify(old)).plans).toBeUndefined();
  });

  it("rejects other JSON", () => {
    const parsed = parseViewerLog(JSON.stringify({ format: "something else" }));
    expect(parsed.activities).toHaveLength(0);
    expect(parsed.replace).toBeUndefined();
  });

  it("makes a safe file name", () => {
    expect(coachLogFileName("hyrox basel/2027")).toBe("hyrox-coach-log-hyrox-basel-2027.json");
  });

  describe("newestViewerLogs", () => {
    const dir = mkdtempSync(join(tmpdir(), "viewer-log-test-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    const write = (name: string, planId: string, exportedAt: string) => {
      const path = join(dir, name);
      writeFileSync(path, JSON.stringify({ format: VIEWER_LOG_FORMAT, planId, exportedAt }));
      return path;
    };

    it("keeps the newest file per plan", () => {
      const a1 = write("a.json", "plan-a", "2026-12-01T10:00:00Z");
      const a2 = write("a (1).json", "plan-a", "2026-12-03T10:00:00Z");
      const b1 = write("b.json", "plan-b", "2026-12-02T10:00:00Z");
      const other = join(dir, "other.json");
      writeFileSync(other, "{}");
      expect(newestViewerLogs([a1, a2, b1, other]).sort()).toEqual([a2, b1].sort());
    });
  });
});
