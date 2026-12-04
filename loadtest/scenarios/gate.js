// Turnstile scan relayed by gate-bridge: POST verify with a member's QR code at a
// branch. Most scans happen at the member's own branch; some elsewhere (denied or
// all-club access), like real traffic. Every admitted scan writes a visit row.
import http from "k6/http";
import { check } from "k6";
import { BACKEND, gates, members, pick } from "../lib/config.js";

const byBranch = Object.fromEntries(gates.map((g) => [g.branch_id, g.token]));

export function gate() {
  const m = pick(members);
  const g = Math.random() < 0.85 && byBranch[m.branch_id] ? { branch_id: m.branch_id, token: byBranch[m.branch_id] } : pick(gates);
  const res = http.post(
    `${BACKEND}/hook/gate/v1/memberships/verify`,
    JSON.stringify({ code: m.code, branch_id: Number(g.branch_id), gate_number: 1 }),
    {
      headers: {
        Authorization: `Bearer ${g.token}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      tags: { name: "gate verify", consumer: "gate" },
    },
  );
  // A refused member is still a 200 with data.valid=false; 429 is the throttle.
  check(res, { "gate 200": (r) => r.status === 200 }, { consumer: "gate" });
}
