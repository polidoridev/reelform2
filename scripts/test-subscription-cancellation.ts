// Run: node --import tsx --experimental-test-module-mocks scripts/test-subscription-cancellation.ts
// Isolated regression checks: no external services or customer changes.
import assert from "node:assert/strict";
import { mock } from "node:test";
import { ApiError } from "../lib/http";

let authenticated = true;
let owner = "user_test";
let scheduled = true;
let renewed = true;
let synced = false;
let reloadDisabled = false;
const account = { stripe_subscription_id: "sub_test", billing_hold: true };
const events: string[] = [];
mock.module("../lib/supabase/server", { namedExports: {
  requireUser: async () => {
    if (!authenticated) throw new ApiError("Sign in required", 401);
    return { id: "user_test" };
  },
  accountFor: async () => account,
  isReelformAdmin: () => false,
  checked: async (value: unknown) => value,
  admin: () => ({ from: () => ({ update: (value: { auto_reload_enabled: boolean }) => ({
    eq: async (_: string, id: string) => {
      assert.equal(id, "user_test");
      reloadDisabled = !value.auto_reload_enabled;
    },
  }) }) }),
} });
mock.module("../lib/commerce/stripe", { namedExports: {
  stripe: () => ({
    subscriptions: {
      retrieve: async () => ({ metadata: { reelform_user_id: owner }, schedule: scheduled ? "sched_test" : null }),
      update: async (_: string, value: { cancel_at_period_end: boolean }) => {
        events.push("update");
        renewed = !value.cancel_at_period_end;
        return value;
      },
    },
    subscriptionSchedules: { release: async () => { events.push("release"); scheduled = false; } },
  }),
  requireBilling: () => { throw new ApiError("Checkout disabled", 503); },
  stripeId: (value: string) => value,
  iso: (seconds: number) => new Date(seconds * 1000).toISOString(),
  validatePrice: async () => {}, ensureCustomer: async () => {}, portal: async () => {},
} });
mock.module("../lib/commerce/billing", { namedExports: {
  syncSubscription: async () => { synced = true; },
  reconcileCheckout: async () => {},
} });
const { POST } = await import("../app/api/billing/[action]/route");
const request = (action: string) => POST(new Request(`http://localhost/api/billing/${action}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
}), { params: Promise.resolve({ action }) });

authenticated = false;
assert.equal((await request("cancel-renewal")).status, 401);
authenticated = true;
owner = "another_user";
assert.equal((await request("cancel-renewal")).status, 403);
assert.deepEqual(events, []);
owner = "user_test";
assert.equal((await request("cancel-renewal")).status, 200);
assert.deepEqual(events, ["release", "update"]);
assert.equal(renewed, false);
assert.equal(synced, true);
assert.equal(reloadDisabled, true);
assert.equal((await request("cancel-renewal")).status, 200);
assert.equal((await request("subscribe")).status, 503);
assert.equal((await request("resume-renewal")).status, 503);
console.log("PASS cancellation with checkout disabled and billing hold; ownership, schedule release, auto-reload, sync, retry, and checkout restrictions");
