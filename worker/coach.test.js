import assert from "node:assert/strict";
import test from "node:test";
import worker, { buildProfileStats, isQualifyingRunActivity } from "./index.js";

const deviceId = "123e4567-e89b-42d3-a456-426614174000";
const endpoint = "https://runstreak.allangraver.workers.dev/api/runhub/coach";
const validPayload = {
  goal: {
    distanceKm: 21.1,
    raceDate: "2026-12-01",
    weeksUntilRace: 6,
    level: "build",
  },
  plan: {
    distanceKm: 21.1,
    level: "build",
    upcomingWeeklyTargetsKm: [30, 32, 34],
  },
  weeks: [
    {
      weekStart: "2026-10-19",
      runCount: 3,
      distanceKm: 24,
      longestRunKm: 12,
      averagePaceSecondsPerKm: 360,
      activityName: "must not reach AI",
    },
  ],
};

function createEnvironment({ withAi = true } = {}) {
  const calls = [];
  const env = {
    FRONTEND_URL: "https://allangraver.github.io/runstreak/",
    RUNHUB_FRONTEND_URL: "https://allangraver.github.io/hlm_runhub/",
    STRAVA_CLIENT_ID: "test-client",
    STRAVA_CLIENT_SECRET: "test-secret",
    STRAVA_KV: {
      async get(key) {
        assert.equal(key, `strava-connection:${deviceId}`);
        return {
          accessToken: "test-token",
          refreshToken: "test-refresh",
          expiresAt: Math.floor(Date.now() / 1000) + 3600,
        };
      },
    },
  };
  if (withAi) {
    env.AI = {
      async run(model, input) {
        calls.push({ model, input });
        return { response: "Fortsæt med en rolig progression." };
      },
    };
  }
  return { env, calls };
}

function createRequest(payload) {
  return new Request(endpoint, {
    method: "POST",
    headers: {
      Origin: "https://allangraver.github.io",
      "Content-Type": "application/json",
      "X-Device-ID": deviceId,
    },
    body: JSON.stringify(payload),
  });
}

test("coach endpoint analyzes validated weekly summaries only", async () => {
  const { env, calls } = createEnvironment();
  const response = await worker.fetch(createRequest(validPayload), env);

  assert.equal(response.status, 200);
  assert.equal((await response.json()).analysis, "Fortsæt med en rolig progression.");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, "@cf/meta/llama-3.1-8b-instruct");
  assert.match(calls[0].input.messages[1].content, /"distanceKm":24/);
  assert.doesNotMatch(calls[0].input.messages[1].content, /must not reach AI/);
});

test("coach endpoint rejects malformed summaries before calling AI", async () => {
  const { env, calls } = createEnvironment();
  const response = await worker.fetch(
    createRequest({ ...validPayload, weeks: [{ ...validPayload.weeks[0], distanceKm: -1 }] }),
    env
  );

  assert.equal(response.status, 400);
  assert.equal(calls.length, 0);
});

test("coach endpoint reports missing Workers AI binding", async () => {
  const { env, calls } = createEnvironment({ withAi: false });
  const response = await worker.fetch(createRequest(validPayload), env);

  assert.equal(response.status, 503);
  assert.equal(calls.length, 0);
});

test("only Run, TrailRun, and VirtualRun activities qualify", () => {
  assert.equal(isQualifyingRunActivity({ sport_type: "Run", type: "Run" }), true);
  assert.equal(isQualifyingRunActivity({ sport_type: "TrailRun", type: "Run" }), true);
  assert.equal(isQualifyingRunActivity({ sport_type: "VirtualRun", type: "VirtualRun" }), true);

  assert.equal(isQualifyingRunActivity({ sport_type: "Walk", type: "Walk" }), false);
  assert.equal(isQualifyingRunActivity({ sport_type: "Ride", type: "Ride" }), false);
  assert.equal(isQualifyingRunActivity({ sport_type: "Hike", type: "Run" }), false);
  assert.equal(isQualifyingRunActivity({ sport_type: "Workout", type: "Run" }), false);

  assert.equal(isQualifyingRunActivity({ type: "Run" }), true);
  assert.equal(isQualifyingRunActivity({ type: "Walk" }), false);
  assert.equal(isQualifyingRunActivity(null), false);
});

test("profile stats derive time, distance, elevation and travel data", () => {
  const stats = buildProfileStats([
    {
      start_date_local: "2026-12-31T23:41:30Z",
      distance: 1620,
      elapsed_time: 600,
      moving_time: 580,
      average_cadence: 160,
      total_elevation_gain: 25,
      location_city: "Aarhus",
      location_country: "Denmark",
    },
    {
      start_date_local: "2027-01-01T05:12:00Z",
      distance: 5000,
      elapsed_time: 1800,
      moving_time: 1700,
      average_cadence: 170,
      total_elevation_gain: 75,
      location_city: "Aarhus",
      location_country: "Denmark",
    }
  ], "2026-12-31");

  assert.equal(stats.latestRescueTime, "23:41");
  assert.equal(stats.earliestStartTime, "05:12");
  assert.equal(stats.favoriteHour, 5);
  assert.equal(stats.morningPercent, 50);
  assert.equal(stats.afternoonPercent, 50);
  assert.equal(stats.longestDistanceKm, 5);
  assert.equal(stats.shortestDistanceKm, 1.62);
  assert.equal(stats.elevationGainMeters, 100);
  assert.equal(stats.averageElevationGainMeters, 50);
  assert.equal(stats.highestElevationGainMeters, 75);
  assert.equal(stats.elevationRunCount, 2);
  assert.equal(stats.travelCities, 1);
  assert.equal(stats.travelCountries, 1);
  assert.equal(stats.longestAverageWeekday, "Fredag");
  assert.equal(stats.longestAverageWeekdayDistanceKm, 5);
  assert.equal(stats.totalElapsedSeconds, 2400);
  assert.equal(stats.totalSteps, 6363);
  assert.equal(stats.cadenceRunCount, 2);
});
