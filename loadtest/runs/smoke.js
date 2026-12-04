// Regression gate: low, fixed load on every endpoint; fails the make target when any
// consumer's p95 or the error rate crosses its line.
import { MIX } from "../lib/config.js";
import { summaryWriter, thresholds } from "../lib/thresholds.js";
export { app } from "../scenarios/app.js";
export { cms } from "../scenarios/cms.js";
export { gate } from "../scenarios/gate.js";

const RPS = Number(__ENV.LT_RPS || 5);
const DURATION = __ENV.LT_DURATION || "2m";

const steady = (exec, rate) => ({
  executor: "constant-arrival-rate",
  exec,
  rate: Math.max(1, Math.round(rate)),
  timeUnit: "1s",
  duration: DURATION,
  preAllocatedVUs: 10,
  maxVUs: 50,
});

export const options = {
  scenarios: {
    app: steady("app", RPS * MIX.app),
    cms: steady("cms", RPS * MIX.cms),
    gate: steady("gate", RPS * MIX.gate),
  },
  thresholds: thresholds(),
};

export const handleSummary = summaryWriter("smoke");
