// Soak: busiest-day peak rate held for hours. Latency is not the point — watch memory
// (Octane worker RSS around the MAX_REQUESTS recycle, Postgres backends, swap) with
// loadtest/stat.sh running alongside.
import { MIX, PEAK_RPS } from "../lib/config.js";
import { summaryWriter, thresholds } from "../lib/thresholds.js";
export { app } from "../scenarios/app.js";
export { cms } from "../scenarios/cms.js";
export { gate } from "../scenarios/gate.js";

const RATE = PEAK_RPS * Number(__ENV.LT_SCALE || 1);
const DURATION = __ENV.LT_DURATION || "4h";

const steady = (exec, share) => ({
  executor: "constant-arrival-rate",
  exec,
  rate: Math.max(1, Math.round(RATE * share * 60)),
  timeUnit: "1m",
  duration: DURATION,
  preAllocatedVUs: 20,
  maxVUs: 400,
});

export const options = {
  scenarios: { app: steady("app", MIX.app), cms: steady("cms", MIX.cms), gate: steady("gate", MIX.gate) },
  thresholds: thresholds(),
};

export const handleSummary = summaryWriter("soak");
