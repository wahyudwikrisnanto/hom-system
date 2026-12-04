// CMS admin through the Nitro /api proxy (the hop prod pays too): the screens an
// admin keeps reloading during the day. One request per iteration.
import http from "k6/http";
import { check } from "k6";
import { FRONTEND, cmsTokens, pick, weighted } from "../lib/config.js";

export const CMS_ENDPOINTS = [
  { name: "cms auth/me", weight: 10, path: "/api/auth/me" },
  { name: "cms customer list", weight: 10, path: "/api/customer?limit=10" },
  { name: "cms customer-membership list", weight: 8, path: "/api/customer-membership?limit=10" },
  { name: "cms transaction list", weight: 6, path: "/api/transaction?limit=10" },
  { name: "cms visit list", weight: 6, path: "/api/visit?limit=10" },
  { name: "cms approval list", weight: 4, path: "/api/approval?limit=10" },
  { name: "cms branch list", weight: 3, path: "/api/branch?limit=10" },
];

const next = weighted(CMS_ENDPOINTS);

export function cms() {
  const { token } = pick(cmsTokens);
  const e = next();
  const res = http.get(`${FRONTEND}${e.path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    tags: { name: e.name, consumer: "cms" },
  });
  check(res, { "cms 2xx": (r) => r.status >= 200 && r.status < 300 }, { consumer: "cms" });
}
