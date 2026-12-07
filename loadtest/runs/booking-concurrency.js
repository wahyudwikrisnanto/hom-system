// Correctness under concurrency for class booking (`POST /app/v1/orders`): many members
// fire at the same instant and the seat count must come out exact. Not a throughput run.
// k6 asserts the status counts here; loadtest/booking-concurrency.sh picks fresh sessions,
// sets their seats before and reads quota and booking rows back from SQL afterwards.
//
//   sellout    LT_Q seats, 200 different members at once on one session
//              -> exactly LT_Q created, the rest refused
//   taps       LT_Q seats, 40 members each sending the same order 5x (the old app does)
//              -> exactly LT_Q created, no member twice
//   opposite   LT_QC seats on each of two sessions, 120 members, half booking [C,D] and
//              half [D,C] -> exactly LT_QC created, no deadlock (no 5xx)
//
// Fixtures: make loadtest-fixtures loadtest-booking-fixtures (500 distinct members).
import http from "k6/http";
import exec from "k6/execution";
import { Counter } from "k6/metrics";
import { SharedArray } from "k6/data";
import { BACKEND } from "../lib/config.js";

const tokens = new SharedArray("tokens", () => {
  const [, ...lines] = open("../fixtures/bookings.csv").trim().split("\n");
  const seen = new Set();
  for (const l of lines) seen.add(l.split(",")[0]);
  return [...seen];
});

// One entry per scenario: sellout, taps, opposite. A session belongs to a class and an
// order must name that class's product, so each scenario carries its own branch/product.
const S = [1, 2, 3, 4].map((n) => Number(__ENV[`LT_SESSION_${n}`]));
const BRANCH = [1, 2, 3].map((n) => Number(__ENV[`LT_BRANCH_${n}`]));
const PRODUCT = [1, 2, 3].map((n) => Number(__ENV[`LT_PRODUCT_${n}`]));
const Q = Number(__ENV.LT_Q || 10);
const QC = Number(__ENV.LT_QC || 8);

const booked = new Counter("booked");
const refused = new Counter("refused");
const serverErrors = new Counter("server_errors");

const burst = (vus, exec_, startTime) => ({
  executor: "per-vu-iterations", // every VU starts together, one request each
  vus,
  iterations: 1,
  maxDuration: "30s",
  exec: exec_,
  startTime,
});

export const options = {
  scenarios: {
    sellout: burst(200, "sellout", "0s"),
    taps: burst(200, "taps", "35s"),
    opposite: burst(120, "opposite", "70s"),
  },
  thresholds: {
    "booked{scenario:sellout}": [`count==${Q}`],
    "booked{scenario:taps}": [`count==${Q}`],
    "booked{scenario:opposite}": [`count==${QC}`],
    server_errors: ["count==0"],
  },
  summaryTrendStats: ["med", "p(95)", "max"],
};

function book(token, scheduleIds, scenario) {
  const res = http.post(
    `${BACKEND}/app/v1/orders`,
    JSON.stringify({ branch_id: BRANCH[scenario], items: [{ product_id: PRODUCT[scenario], qty: 1, schedule_ids: scheduleIds }] }),
    {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
      tags: { name: "concurrent booking" },
    },
  );
  booked.add(res.status === 201 ? 1 : 0);
  refused.add(res.status === 400 ? 1 : 0);
  serverErrors.add(res.status !== 201 && res.status !== 400 ? 1 : 0);
}

export function sellout() {
  book(tokens[exec.scenario.iterationInTest], [S[0]], 0);
}

export function taps() {
  // 40 members, each VU repeats one member's order: VUs 0..199 map onto members 200..239
  book(tokens[200 + (exec.scenario.iterationInTest % 40)], [S[1]], 1);
}

export function opposite() {
  const i = exec.scenario.iterationInTest;
  book(tokens[300 + i], i % 2 === 0 ? [S[2], S[3]] : [S[3], S[2]], 2);
}
