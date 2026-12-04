// Pass/fail lines. Per-endpoint p95 so a regression names its endpoint.
import { APP_ENDPOINTS } from "../scenarios/app.js";
import { CMS_ENDPOINTS } from "../scenarios/cms.js";

// LT_P95 (ms) puts one line on every consumer, e.g. 5000 for a capacity ceiling.
const one = Number(__ENV.LT_P95 || 0);
export const P95 = one ? { gate: one, app: one, cms: one } : { gate: 300, app: 500, cms: 800 };

export function thresholds({ abort = false } = {}) {
  const t = {
    http_req_failed: [{ threshold: "rate<0.01", abortOnFail: abort, delayAbortEval: "30s" }],
    "http_req_duration{consumer:gate}": [{ threshold: `p(95)<${P95.gate}`, abortOnFail: abort, delayAbortEval: "30s" }],
    "http_req_duration{consumer:app}": [{ threshold: `p(95)<${P95.app}`, abortOnFail: abort, delayAbortEval: "30s" }],
    "http_req_duration{consumer:cms}": [{ threshold: `p(95)<${P95.cms}`, abortOnFail: abort, delayAbortEval: "30s" }],
  };
  // Per-endpoint lines only report (no abort): they make the summary table readable.
  for (const e of APP_ENDPOINTS) t[`http_req_duration{name:${e.name}}`] = [`p(95)<${P95.app}`];
  for (const e of CMS_ENDPOINTS) t[`http_req_duration{name:${e.name}}`] = [`p(95)<${P95.cms}`];
  t["http_req_duration{name:gate verify}"] = [`p(95)<${P95.gate}`];
  return t;
}

// Summary written next to the dashboard export: results/<run>-<stamp>.json
export function summaryWriter(run) {
  return (data) => {
    const stamp = __ENV.LT_STAMP || new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    return {
      [`results/${run}-${stamp}.json`]: JSON.stringify(data, null, 1),
      stdout: textSummary(data),
    };
  };
}

function textSummary(data) {
  const rows = Object.entries(data.metrics)
    .filter(([k]) => k.startsWith("http_req_duration{name:"))
    .map(([k, m]) => {
      const v = m.values;
      const ok = m.thresholds ? Object.values(m.thresholds).every((x) => x.ok) : true;
      return `${ok ? "ok  " : "FAIL"} ${k.slice(23, -1).padEnd(34)} p50 ${v.med.toFixed(0).padStart(6)}  p95 ${v["p(95)"].toFixed(0).padStart(6)}  max ${v.max.toFixed(0).padStart(6)} ms`;
    });
  const reqs = data.metrics.http_reqs?.values;
  const failed = data.metrics.http_req_failed?.values?.rate ?? 0;
  return [
    "",
    `requests ${reqs?.count ?? 0}  rate ${(reqs?.rate ?? 0).toFixed(1)}/s  failed ${(failed * 100).toFixed(2)}%`,
    ...rows,
    "",
  ].join("\n");
}
