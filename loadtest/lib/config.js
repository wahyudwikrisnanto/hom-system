// Shared fixtures + traffic mix, loaded once per k6 instance (SharedArray).
import { SharedArray } from "k6/data";

// Fixture CSVs hold ids, codes and Sanctum tokens: no quoting or embedded commas.
const csv = (file) =>
  new SharedArray(file, () => {
    const [head, ...lines] = open(`../fixtures/${file}`).trim().split("\n");
    const keys = head.split(",");
    return lines.map((l) => Object.fromEntries(l.split(",").map((v, i) => [keys[i], v])));
  });

export const BACKEND = __ENV.BACKEND_URL || "http://localhost:18001";
export const FRONTEND = __ENV.FRONTEND_URL || "http://localhost:13000";

export const members = csv("members.csv");
export const gates = csv("gate.csv");
export const cmsTokens = csv("cms.csv");

// Share of requests per consumer. Guessed until loadtest/profile/mix.json is measured
// from prod (plan §2b); the file wins when present.
let measured = null;
try {
  measured = JSON.parse(open("../profile/mix.json"));
} catch (_) {
  /* not measured yet */
}
// LT_MIX="app=0.85,cms=0.15,gate=0" overrides both, e.g. to leave the gate out.
const envMix = __ENV.LT_MIX
  ? Object.fromEntries(__ENV.LT_MIX.split(",").map((kv) => kv.split("=")).map(([k, v]) => [k, Number(v)]))
  : null;
export const MIX = { app: 0, cms: 0, gate: 0, ...(envMix || measured?.share || { app: 0.75, cms: 0.15, gate: 0.1 }) };

export const day = JSON.parse(open("../profile/busiest-day.json"));
export const PEAK_RPS = day.peak / day.bucket_seconds; // ≈ 9 req/s at 10:00

export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

export function weighted(list) {
  const total = list.reduce((s, e) => s + e.weight, 0);
  return () => {
    let r = Math.random() * total;
    for (const e of list) if ((r -= e.weight) < 0) return e;
    return list[list.length - 1];
  };
}
