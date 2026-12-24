import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { NormalizedActivity } from "../../src/import/types.js";

const home = mkdtempSync(join(tmpdir(), "store-test-"));
vi.stubEnv("HYROX_COACH_HOME", home);

const { execute, initDatabase, queryJson } = await import("../../src/db/client.js");
const { migrate } = await import("../../src/db/migrate.js");
const { storeActivities, storePlanProgress } = await import("../../src/db/store.js");

const activity = (over: Partial<NormalizedActivity>): NormalizedActivity => ({
  source: "manual",
  externalId: "p/1",
  sport: "run",
  startDate: "2026-12-01T12:00:00.000Z",
  elapsedTime: 3600,
  ...over,
});

beforeAll(async () => {
  await initDatabase();
  migrate(true);
});
beforeEach(() => execute("DELETE FROM activities; DELETE FROM plan_sessions;"));
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("storeActivities", () => {
  it("keeps two manual sessions of similar length on the same day", () => {
    const both = [activity({}), activity({ externalId: "p/2", sport: "strength" })];
    expect(storeActivities(both)).toEqual({ inserted: 2, updated: 0, duplicates: 0 });
    expect(storeActivities(both)).toEqual({ inserted: 0, updated: 2, duplicates: 0 });
  });

  it("does not confuse a tracker session at noon with a manual one, in either order", () => {
    const manual = activity({});
    const garmin = activity({ source: "garmin", externalId: "g" });
    expect(storeActivities([manual]).inserted).toBe(1);
    expect(storeActivities([garmin]).inserted).toBe(1);
    expect(storeActivities([activity({ externalId: "p/2" })]).inserted).toBe(1);
  });

  it("still stores a session from two trackers once", () => {
    const garmin = activity({ source: "garmin", externalId: "g" });
    const strava = activity({ source: "strava", externalId: "s" });
    expect(storeActivities([garmin, strava])).toEqual({ inserted: 1, updated: 0, duplicates: 1 });
  });
});

describe("storePlanProgress", () => {
  it("replaces the state of that plan only", () => {
    const session = { id: "w1", date: "2026-12-01", sport: "run", completed: false };
    storePlanProgress({ planId: "a", sessions: [session, { ...session, id: "w2" }] });
    storePlanProgress({ planId: "b", sessions: [session] });
    storePlanProgress({
      planId: "a",
      sessions: [
        { ...session, completed: true, edits: { name: { from: "Coach's run", to: "Mine" } } },
      ],
    });

    const rows = queryJson<{ plan_id: string; completed: number; edits: string | null }>(
      "SELECT plan_id, completed, edits FROM plan_sessions ORDER BY plan_id"
    );
    expect(rows.map((r) => [r.plan_id, r.completed])).toEqual([
      ["a", 1],
      ["b", 0],
    ]);
    expect(JSON.parse(rows[0].edits!)).toEqual({ name: { from: "Coach's run", to: "Mine" } });
  });
});
