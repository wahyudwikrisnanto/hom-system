// Max throughput of class booking (`POST /app/v1/orders`, a free class session).
// Each iteration books its own (member, session) row from fixtures/bookings.csv
// (make loadtest-booking-fixtures), so no request is refused as already booked; the run
// stops when the rows run out. Rate stepped through LT_STEPS req/s, LT_HOLD each.
import http from "k6/http";
import exec from "k6/execution";
import { check } from "k6";
import { SharedArray } from "k6/data";
import { BACKEND } from "../lib/config.js";

const rows = new SharedArray("bookings", () => {
  const [, ...lines] = open("../fixtures/bookings.csv").trim().split("\n");
  return lines.map((l) => l.split(","));
});

const STEPS = (__ENV.LT_STEPS || "5,10,20,30,40,60,80,100").split(",").map(Number);
const HOLD = __ENV.LT_HOLD || "40s";
const P95 = Number(__ENV.LT_P95 || 1000);
const OFFSET = Number(__ENV.LT_OFFSET || 1); // rows already spent by a manual check

export const options = {
  scenarios: {
    booking: {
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
  const i = exec.scenario.iterationInTest + OFFSET;
  if (i >= rows.length) exec.test.abort("booking rows used up: mint more (LT_MEMBERS)");
  const [token, branchId, productId, scheduleId] = rows[i];
  const res = http.post(
    `${BACKEND}/app/v1/orders`,
    JSON.stringify({ branch_id: Number(branchId), items: [{ product_id: Number(productId), qty: 1, schedule_ids: [Number(scheduleId)] }] }),
    {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
      tags: { name: "app orders store" },
    },
  );
  check(res, { "201": (r) => r.status === 201 });
}

export function handleSummary(data) {
  const stamp = __ENV.LT_STAMP || new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return { [`results/booking-${stamp}.json`]: JSON.stringify(data, null, 1) };
}
