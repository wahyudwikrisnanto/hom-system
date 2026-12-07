// Hot-session class booking: the 09:00 pattern from production, where a whole crowd books
// one session the moment it opens. Every request is a different member on the SAME session,
// so the row lock on that session is contended (booking.js spreads members over many
// sessions and never queues on it). A light stream of GET app/v1/branches runs alongside:
// those requests take no lock, so their latency is the collateral damage of workers parked
// behind the session lock.
// Needs make loadtest-booking-fixtures first (members + a raised quota on the session).
import http from "k6/http";
import exec from "k6/execution";
import { check } from "k6";
import { SharedArray } from "k6/data";
import { BACKEND } from "../lib/config.js";

const rows = new SharedArray("bookings", () => {
  const [, ...lines] = open("../fixtures/bookings.csv").trim().split("\n");
  const seen = new Set();
  const out = [];
  for (const l of lines) {
    const c = l.split(",");
    if (seen.has(c[0])) continue;
    seen.add(c[0]);
    out.push(c);
  }
  return out;
});

const RATE = Number(__ENV.LT_HOT_RATE || 100); // bookings per second, all on one session
const DURATION = __ENV.LT_HOT_DURATION || "5s";
const BG_RATE = Number(__ENV.LT_BG_RATE || 20);

// One session for everybody: the first row's.
const [, HOT_BRANCH, HOT_PRODUCT, HOT_SCHEDULE] = (() => {
  const [, ...lines] = open("../fixtures/bookings.csv").trim().split("\n");
  return lines[0].split(",");
})();

export const options = {
  scenarios: {
    hot: {
      executor: "constant-arrival-rate",
      exec: "book",
      rate: RATE,
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: 200,
      maxVUs: 600,
    },
    background: {
      executor: "constant-arrival-rate",
      exec: "browse",
      rate: BG_RATE,
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: 20,
      maxVUs: 200,
    },
  },
  // Never fail: they only make k6 keep per-name sub-metrics for handleSummary.
  thresholds: {
    "http_req_duration{name:hot booking}": ["max>=0"],
    "http_req_duration{name:browse branches}": ["max>=0"],
    "http_req_failed{name:hot booking}": ["rate>=0"],
  },
  summaryTrendStats: ["med", "p(90)", "p(95)", "p(99)", "max"],
};

export function book() {
  const i = exec.scenario.iterationInTest;
  if (i >= rows.length) exec.test.abort("not enough distinct members for this rate x duration");
  const [token] = rows[i];
  const res = http.post(
    `${BACKEND}/app/v1/orders`,
    JSON.stringify({ branch_id: Number(HOT_BRANCH), items: [{ product_id: Number(HOT_PRODUCT), qty: 1, schedule_ids: [Number(HOT_SCHEDULE)] }] }),
    {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
      tags: { name: "hot booking" },
    },
  );
  check(res, { "201": (r) => r.status === 201 });
}

export function browse() {
  const [token] = rows[exec.scenario.iterationInTest % rows.length];
  http.get(`${BACKEND}/app/v1/branches`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    tags: { name: "browse branches" },
  });
}

export function handleSummary(data) {
  const stamp = __ENV.LT_STAMP || new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const m = (n, k) => data.metrics[`http_req_duration{name:${n}}`]?.values?.[k];
  const line = (n) => `${n}: med ${m(n, "med")?.toFixed(0)} p95 ${m(n, "p(95)")?.toFixed(0)} p99 ${m(n, "p(99)")?.toFixed(0)} max ${m(n, "max")?.toFixed(0)} ms`;
  const fail = data.metrics["http_req_failed{name:hot booking}"]?.values?.rate;
  const out = `${line("hot booking")} (failed ${(fail * 100).toFixed(1)}%)\n${line("browse branches")}\n`;
  return { [`results/booking-hot-${stamp}.json`]: JSON.stringify(data, null, 1), stdout: out };
}
