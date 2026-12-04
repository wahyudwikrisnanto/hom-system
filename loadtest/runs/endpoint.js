// Max throughput of one app endpoint: arrival rate stepped through LT_STEPS req/s,
// LT_HOLD each, random member token per request. Stops when p95 > LT_P95 ms or errors
// > 1%; the ceiling is the last step whose achieved rate matched its target.
//   make loadtest-endpoint LT_PATH=/app/v1/orders
import http from "k6/http";
import { check } from "k6";
import { BACKEND, members, pick } from "../lib/config.js";

const PATH = __ENV.LT_PATH || "/app/v1/orders";
const STEPS = (__ENV.LT_STEPS || "10,20,40,60,80,100,130,160,200,250,300").split(",").map(Number);
const HOLD = __ENV.LT_HOLD || "1m";
const P95 = Number(__ENV.LT_P95 || 1000);

export const options = {
  scenarios: {
    endpoint: {
      executor: "ramping-arrival-rate",
      startRate: STEPS[0],
      timeUnit: "1s",
      preAllocatedVUs: 50,
      maxVUs: 1500,
      stages: STEPS.flatMap((t) => [
        { target: t, duration: "10s" },
        { target: t, duration: HOLD },
      ]),
    },
  },
  thresholds: {
    http_req_failed: [{ threshold: "rate<0.01", abortOnFail: !__ENV.LT_NO_ABORT, delayAbortEval: "20s" }],
    http_req_duration: [{ threshold: `p(95)<${P95}`, abortOnFail: !__ENV.LT_NO_ABORT, delayAbortEval: "20s" }],
  },
  summaryTrendStats: ["med", "p(90)", "p(95)", "p(99)", "max"],
};

export default function () {
  const m = pick(members);
  const res = http.get(`${BACKEND}${PATH}`, {
    headers: { Authorization: `Bearer ${m.token}`, Accept: "application/json" },
    tags: { name: PATH },
  });
  check(res, { "2xx": (r) => r.status >= 200 && r.status < 300 });
}

export function handleSummary(data) {
  const stamp = __ENV.LT_STAMP || new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return { [`results/endpoint-${stamp}.json`]: JSON.stringify(data, null, 1) };
}
