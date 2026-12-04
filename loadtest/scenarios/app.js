// Mobile app API: one request per iteration, endpoint picked by weight, as a random
// member holding a live membership. Weights are a first guess; replace with the
// endpoint shares measured from prod.
import http from "k6/http";
import { check } from "k6";
import { BACKEND, members, pick, weighted } from "../lib/config.js";

const today = () => new Date().toISOString().slice(0, 10);

export const APP_ENDPOINTS = [
  { name: "app auth/me", weight: 6, path: () => "/app/v1/auth/me" },
  { name: "app user/memberships/state", weight: 10, path: () => "/app/v1/user/memberships/state" },
  { name: "app user/memberships", weight: 8, path: () => "/app/v1/user/memberships" },
  { name: "app memberships/qr", weight: 8, path: () => "/app/v1/memberships/qr" },
  { name: "app notifications/count", weight: 10, path: () => "/app/v1/notifications/count" },
  { name: "app banners", weight: 6, path: () => "/app/v1/banners" },
  { name: "app class-schedules", weight: 8, path: (m) => `/app/v1/class-schedules?branch_id=${m.branch_id}&date=${today()}` },
  { name: "app user/activities", weight: 3, path: () => "/app/v1/user/activities" },
  { name: "app user/classes", weight: 3, path: () => "/app/v1/user/classes" },
  { name: "app branches", weight: 3, path: () => "/app/v1/branches" },
  { name: "app personal-trainers", weight: 2, path: (m) => `/app/v1/personal-trainers?branch_id=${m.branch_id}` },
  { name: "app orders", weight: 2, path: () => "/app/v1/orders" },
  { name: "app notifications", weight: 3, path: () => "/app/v1/notifications" },
];

const next = weighted(APP_ENDPOINTS);

export function app() {
  const m = pick(members);
  const e = next();
  const res = http.get(`${BACKEND}${e.path(m)}`, {
    headers: { Authorization: `Bearer ${m.token}`, Accept: "application/json" },
    tags: { name: e.name, consumer: "app" },
  });
  check(res, { "app 2xx": (r) => r.status >= 200 && r.status < 300 }, { consumer: "app" });
}
