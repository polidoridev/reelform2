import type { AccountRow } from "./types";
import type Stripe from "stripe";
import { admin, checked } from "@/lib/supabase/server";
import { ApiError } from "@/lib/http";
import { stripe, stripeId, iso } from "./stripe";
import { planByPrice } from "./pricing";
export async function balances(userId: string) {
  // Use the same database clock as reservation and refill decisions.
  const { data } = await checked(
    admin().rpc("rf_balances", { p_user: userId }),
  );
  return data as {
    total: number;
    subscription: number;
    purchased: number;
    nextReset: string | null;
    nextGrant: string | null;
    nextExpiry: string | null;
    nextExpiryCredits: number;
  };
}
export async function syncSubscription(
  sub: Stripe.Subscription,
  eventTime = Math.floor(Date.now() / 1000),
  paymentConfirmed = false,
) {
  const customer = stripeId(sub.customer);
  if (!customer) return;
  const { data: account } = await checked(
    admin()
      .from("rf_accounts")
      .select("*")
      .eq("stripe_customer_id", customer)
      .maybeSingle(),
  );
  if (!account || sub.metadata.reelform_user_id !== account.user_id) return;
  const mapped = planByPrice(sub.items.data[0]?.price.id || "");
  if (!mapped) return;
  // Never let an old subscription's event overwrite a newer subscription.
  if (
    account.stripe_subscription_id &&
    account.stripe_subscription_id !== sub.id
  ) {
    const current = await stripe().subscriptions.retrieve(
      account.stripe_subscription_id,
    );
    if (!["canceled", "incomplete_expired"].includes(current.status)) return;
  }
  await checked(
    admin()
      .from("rf_accounts")
      .update({
        stripe_subscription_id: sub.id,
        // A pending or failed renewal must not unlock an unpaid plan.
        ...(paymentConfirmed ? { plan: mapped.plan.id, cadence: mapped.cadence } : {}),
        subscription_status: sub.status,
        cancel_at_period_end: sub.cancel_at_period_end,
        stripe_updated_at: eventTime,
        ...(["canceled", "unpaid", "past_due"].includes(sub.status)
          ? { auto_reload_enabled: false }
          : {}),
      })
      .eq("user_id", account.user_id)
      .lte("stripe_updated_at", eventTime),
  );
}
export async function fulfillInvoice(invoice: Stripe.Invoice) {
  if (
    invoice.status !== "paid" ||
    !["subscription_create", "subscription_cycle"].includes(
      invoice.billing_reason || "",
    )
  )
    return;
  const subscriptionId = stripeId(
    invoice.parent?.subscription_details?.subscription,
  );
  if (!subscriptionId) return;
  const sub = await stripe().subscriptions.retrieve(subscriptionId);
  const customer = stripeId(sub.customer);
  if (!customer) return;
  const { data: account } = await checked(
    admin()
      .from("rf_accounts")
      .select("*")
      .eq("stripe_customer_id", customer)
      .maybeSingle(),
  );
  if (!account) return;
  if (sub.metadata.reelform_user_id !== account.user_id) return;
  const line = invoice.lines.data.find(
    (l) =>
      l.pricing?.price_details?.price &&
      planByPrice(stripeId(l.pricing.price_details.price) || ""),
  );
  const mapped = line
    ? planByPrice(stripeId(line.pricing?.price_details?.price) || "")
    : null;
  if (!mapped || !line?.period) return;
  await syncSubscription(sub, undefined,
    sub.status === "active" && stripeId(sub.latest_invoice) === invoice.id &&
    sub.items.data[0]?.price.id === stripeId(line.pricing?.price_details?.price));
  await checked(
    admin().rpc("rf_grant_subscription", {
      p_user: account.user_id,
      p_invoice: invoice.id,
      p_plan: mapped.plan.id,
      p_cadence: mapped.cadence,
      p_start: iso(line.period.start),
      p_end: iso(line.period.end),
      p_credits: mapped.plan.credits,
    }),
  );
}
// Repair a Checkout return if its webhook has not arrived (or was missed).
// fulfillInvoice checks the paid invoice, customer, user metadata and price,
// and the grant RPC is idempotent by invoice ID.
export async function reconcileSubscriptionCheckout(customer: string) {
  const api = stripe();
  const subscriptions = await api.subscriptions.list({
    customer,
    status: "all",
    limit: 10,
  });
  for (const sub of subscriptions.data) {
    if (sub.status !== "active") continue;
    const invoices = await api.invoices.list({
      subscription: sub.id,
      status: "paid",
      limit: 3,
    });
    for (const invoice of invoices.data) await fulfillInvoice(invoice);
  }
}
export async function fulfillPayment(pi: Stripe.PaymentIntent) {
  if (
    pi.status !== "succeeded" ||
    pi.currency !== "usd" ||
    !pi.metadata.reelform_order_id
  )
    return;
  const { data: order } = await checked(
    admin()
      .from("rf_orders")
      .select("*")
      .eq("id", pi.metadata.reelform_order_id)
      .maybeSingle(),
  );
  if (!order) return;
  const { data: account } = await checked(
    admin()
      .from("rf_accounts")
      .select("stripe_customer_id")
      .eq("user_id", order.user_id)
      .single(),
  );
  if (
    stripeId(pi.customer) !== account?.stripe_customer_id ||
    pi.amount_received !== order.amount_cents
  )
    throw new ApiError("Payment does not match this order.", 409);
  let receipt: string | null = null;
  const chargeId = stripeId(pi.latest_charge);
  if (chargeId)
    receipt = (await stripe().charges.retrieve(chargeId)).receipt_url;
  await checked(
    admin().rpc("rf_fulfill_topup", {
      p_order: order.id,
      p_payment: pi.id,
      p_receipt: receipt,
    }),
  );
}
// The return URL is only a hint: retrieve the session and verify ownership and
// payment server-side. Both webhook and return use the same idempotent grants.
export async function reconcileCheckout(account: AccountRow, sessionId: string) {
  const session = await stripe().checkout.sessions.retrieve(sessionId);
  if (!account.stripe_customer_id || stripeId(session.customer) !== account.stripe_customer_id)
    throw new ApiError("This checkout does not belong to your account.", 403);
  if (session.status !== "complete" || session.payment_status !== "paid")
    return { ready: false };
  if (session.mode === "subscription") {
    const id = stripeId(session.subscription);
    if (!id) return { ready: false };
    const sub = await stripe().subscriptions.retrieve(id);
    if (sub.metadata.reelform_user_id !== account.user_id)
      throw new ApiError("This subscription could not be verified.", 403);
    const invoiceId = stripeId(session.invoice);
    if (!invoiceId) return { ready: false };
    await fulfillInvoice(await stripe().invoices.retrieve(invoiceId));
    const { data: updated } = await checked(admin().from("rf_accounts")
      .select("plan,paid_until,stripe_subscription_id").eq("user_id", account.user_id).single());
    return { ready: !!updated && updated.stripe_subscription_id === id && updated.plan !== "free" &&
      Date.parse(updated.paid_until || "") > Date.now() };
  }
  const paymentId = stripeId(session.payment_intent);
  if (session.mode !== "payment" || !paymentId) return { ready: false };
  const payment = await stripe().paymentIntents.retrieve(paymentId);
  await fulfillPayment(payment);
  const { data: order } = await checked(admin().from("rf_orders").select("status")
    .eq("id", payment.metadata.reelform_order_id || "")
    .eq("user_id", account.user_id).maybeSingle());
  return { ready: order?.status === "paid" };
}
