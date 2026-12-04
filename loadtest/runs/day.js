// Busiest-day replay (2026-12-02): 96 fifteen-minute buckets, each compressed to
// LT_BUCKET_SECONDS (default 75 s → whole day in 2 h) at the bucket's real request
// rate × LT_SCALE. Bursts overlay the 10:00 and 20:00 peaks: the 15-minute average hides
// short spikes (class start at the gates, app opens after a push).
import { MIX, day } from "../lib/config.js";
import { summaryWriter, thresholds } from "../lib/thresholds.js";
export { app } from "../scenarios/app.js";
export { cms } from "../scenarios/cms.js";
export { gate } from "../scenarios/gate.js";

const BUCKET = Number(__ENV.LT_BUCKET_SECONDS || 75);
const SCALE = Number(__ENV.LT_SCALE || 1);
const BURST_X = Number(__ENV.LT_BURST_X || 4);
const FROM = Number(__ENV.LT_FROM_BUCKET || 0);
const TO = Number(__ENV.LT_TO_BUCKET || day.buckets.length);
const buckets = day.buckets.slice(FROM, TO);

const rps = (b) => (b.requests / day.bucket_seconds) * SCALE;

// k6 needs integer targets per timeUnit: count per minute keeps fractions meaningful.
const replay = (exec, share) => ({
  executor: "ramping-arrival-rate",
  exec,
  startRate: Math.round(rps(buckets[0]) * share * 60),
  timeUnit: "1m",
  preAllocatedVUs: 20,
  maxVUs: 400,
  stages: buckets.map((b) => ({ target: Math.round(rps(b) * share * 60), duration: `${BUCKET}s` })),
});

const burstAt = (label) => {
  const i = buckets.findIndex((b) => b.at === label);
  return i < 0 ? null : { i, rate: rps(buckets[i]) * (BURST_X - 1) };
};

const scenarios = {
  app: replay("app", MIX.app),
  cms: replay("cms", MIX.cms),
  gate: replay("gate", MIX.gate),
};
for (const label of ["10:00", "20:00"]) {
  const b = burstAt(label);
  if (!b) continue;
  for (const [exec, share] of [["app", MIX.app], ["gate", MIX.gate]]) {
    scenarios[`burst_${exec}_${label.replace(":", "")}`] = {
      executor: "constant-arrival-rate",
      exec,
      rate: Math.max(1, Math.round(b.rate * share * 60)),
      timeUnit: "1m",
      startTime: `${b.i * BUCKET + Math.floor(BUCKET / 3)}s`,
      duration: "30s",
      preAllocatedVUs: 20,
      maxVUs: 400,
    };
  }
}

export const options = { scenarios, thresholds: thresholds() };
export const handleSummary = summaryWriter("day");
