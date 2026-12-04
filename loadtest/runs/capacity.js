// Capacity ceiling: same mix, total rate stepped as multiples of the busiest-day peak
// (≈9 req/s). Aborts once the error rate or a consumer's p95 breaks; the ceiling is
// the last step that held. Read it off the dashboard (http_reqs vs p95 over time).
import { MIX, PEAK_RPS } from "../lib/config.js";
import { summaryWriter, thresholds } from "../lib/thresholds.js";
export { app } from "../scenarios/app.js";
export { cms } from "../scenarios/cms.js";
export { gate } from "../scenarios/gate.js";

const STEPS = (__ENV.LT_STEPS || "1,2,4,6,8,12,16,24,32").split(",").map(Number);
const HOLD = __ENV.LT_HOLD || "3m";

const stepped = (exec, share) => ({
  executor: "ramping-arrival-rate",
  exec,
  startRate: 0,
  timeUnit: "1s",
  preAllocatedVUs: 50,
  maxVUs: 3000,
  stages: STEPS.flatMap((x) => {
    const target = Math.max(1, Math.round(PEAK_RPS * x * share));
    return [
      { target, duration: "20s" },
      { target, duration: HOLD },
    ];
  }),
});

// A consumer with no share (LT_MIX gate=0) gets no scenario at all.
export const options = {
  scenarios: Object.fromEntries(
    ["app", "cms", "gate"].filter((c) => MIX[c] > 0).map((c) => [c, stepped(c, MIX[c])]),
  ),
  thresholds: thresholds({ abort: __ENV.LT_NO_ABORT ? false : true }),
};

export const handleSummary = summaryWriter("capacity");
