import { z } from "zod";
import { requireUser, accountFor, admin, checked } from "@/lib/supabase/server";
import { ApiError, readJson, errorResponse, noStore } from "@/lib/http";
import { stripe } from "@/lib/commerce/stripe";
import { reconcileCheckout } from "@/lib/commerce/billing";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ action: string }> },
) {
  try {
    const { action } = await params;
    if (!["confirm-checkout", "cancel-checkout"].includes(action))
      throw new ApiError("Reelform is closing. Purchases and renewal changes are closed.", 410);
    const user = await requireUser(request);
    const account = await accountFor(user);
    const body = await readJson(request);
    if (action === "confirm-checkout") {
      const sessionId = z.string().regex(/^cs_[a-zA-Z0-9_]+$/).max(255).parse(body.sessionId);
      return noStore(await reconcileCheckout(account, sessionId));
    }
    const api = stripe();
    if (action === "cancel-checkout") {
      const { data: pending } = await checked(
        admin()
          .from("rf_checkout_sessions")
          .select("*")
          .eq("user_id", user.id)
          .maybeSingle(),
      );
      if (pending?.stripe_session_id) {
        const session = await api.checkout.sessions.retrieve(
          pending.stripe_session_id,
        );
        if (session.status === "open")
          await api.checkout.sessions.expire(session.id);
        await checked(
          admin()
            .from("rf_checkout_sessions")
            .delete()
            .eq("user_id", user.id)
            .eq("id", pending.id),
        );
      }
      return noStore({ ok: true });
    }
    throw new ApiError("Unknown billing action.", 404);
  } catch (error) {
    if (error instanceof z.ZodError)
      return errorResponse(new ApiError("Please check your billing choices."));
    return errorResponse(error);
  }
}
