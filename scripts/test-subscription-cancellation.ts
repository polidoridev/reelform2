// Run: node --import tsx --experimental-test-module-mocks scripts/test-subscription-cancellation.ts
// Isolated regression checks: no external services or customer changes.
import assert from "node:assert/strict";
import { mock } from "node:test";
import { ApiError } from "../lib/http";

mock.module("../lib/supabase/server", { namedExports: {
  requireUser: async () => { throw new ApiError("Sign in required", 401); },
  accountFor: async () => {}, admin: () => {}, checked: () => {},
} });
const { POST } = await import("../app/api/billing/[action]/route");
const request = (action: string) => POST(new Request(`http://localhost/api/billing/${action}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
}), { params: Promise.resolve({ action }) });

for (const action of ["subscribe", "change-plan", "topup", "auto-reload", "resume-renewal", "cancel-renewal", "cancel-change", "portal"]) {
  assert.equal((await request(action)).status, 410, action);
}
for (const action of ["confirm-checkout", "cancel-checkout"]) {
  assert.equal((await request(action)).status, 401, action);
}
console.log("PASS purchases and renewal changes are closed, checkout reconciliation requires sign-in");
