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
import type { Workout } from "../../src/schema/training-plan.js";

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
const now = new Date("2026-12-04T10:00:00");

describe("viewer coach log", () => {
  it("viewer and importer agree on the format name", () => {
    expect(COACH_LOG_FORMAT).toBe(VIEWER_LOG_FORMAT);
  });

  it("exports added sessions up to today only, oldest first", () => {
    const log = buildCoachLog("plan-a", added, { "user-1": true }, now);
    expect(log.workouts.map((w) => w.id)).toEqual(["user-1", "user-2"]);
    expect(log.workouts[0].completed).toBe(true);
    expect(log.workouts[1].completed).toBe(false);
  });

  it("round-trips into manual activities", () => {
    const text = JSON.stringify(buildCoachLog("plan-a", added, {}, now));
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
    const parsed = parseViewerLog(JSON.stringify(buildCoachLog("plan-a", {}, {}, now)));
    expect(parsed.activities).toHaveLength(0);
    expect(parsed.replace).toHaveLength(1);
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
