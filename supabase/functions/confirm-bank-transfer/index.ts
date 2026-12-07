import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";

type BankVerificationRequest = {
  bookingId?: unknown;
  transactionReference?: unknown;
  receivedDate?: unknown;
  statementLineId?: unknown;
};

const env = (name: string) => Deno.env.get(name)?.trim() ?? "";
const headers = { "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { headers, status });

async function processConfirmedBooking(supabaseUrl: string, serviceKey: string, bookingId: string) {
  const response = await fetch(`${supabaseUrl}/functions/v1/process-booking-integrations`, {
    method: "POST",
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ bookingId, limit: 10 }),
  });
  if (!response.ok) throw new Error(`booking_integrations_${response.status}`);
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers });
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const supabaseUrl = env("SUPABASE_URL");
  const anonKey = env("SUPABASE_ANON_KEY");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const token = (request.headers.get("Authorization") ?? "").replace(/^Bearer\s+/iu, "");
  if (!supabaseUrl || !anonKey || !serviceKey) return json({ error: "server_configuration_unavailable" }, 503);
  const userClient = createClient(supabaseUrl, anonKey, { auth: { autoRefreshToken: false, persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data: userData, error: userError } = await userClient.auth.getUser(token);
  if (userError || !userData.user) return json({ error: "invalid_session" }, 401);
  const [{ data: claims }, { data: staff }] = await Promise.all([
    userClient.auth.getClaims(token),
    userClient.from("staff_members").select("id, status").eq("user_id", userData.user.id).eq("status", "active").maybeSingle(),
  ]);
  if (!staff || claims?.claims?.aal !== "aal2" || claims.claims.sub !== userData.user.id) return json({ error: "aal2_staff_access_required" }, 403);

  let body: BankVerificationRequest;
  try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
  const bookingId = typeof body.bookingId === "string" ? body.bookingId : "";
  const transactionReference = typeof body.transactionReference === "string" ? body.transactionReference.trim().toUpperCase() : "";
  const receivedDate = body.receivedDate === undefined ? null : body.receivedDate;
  const statementLineId = body.statementLineId === undefined ? null : body.statementLineId;
  if (!/^[0-9a-f-]{36}$/iu.test(bookingId) || !/^[A-Z0-9 ./-]{6,80}$/u.test(transactionReference)) return json({ error: "invalid_bank_verification" }, 400);
  if (receivedDate !== null && (typeof receivedDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(receivedDate))) return json({ error: 'invalid_receipt_date' }, 400);
  if (statementLineId !== null && (typeof statementLineId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(statementLineId))) return json({ error: 'invalid_statement_identity' }, 400);

  const admin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  // The RPC locks bank_transfer_pending, delegates the existing booking payment
  // confirmation, then records the verified receipt and durable Xero outbox atomically.
  const { data: confirmation, error } = await admin.rpc("confirm_verified_bank_deposit", {
    p_booking_id: bookingId, p_transaction_reference: transactionReference,
    p_verified_by: userData.user.id, p_received_date: receivedDate,
    p_statement_line_id: statementLineId,
  });
  if (error) return json({ error: /^[a-z_]+$/.test(error.message) ? error.message : "bank_transfer_confirmation_failed" }, 409);
  if (!confirmation?.confirmed || confirmation.bookingId !== bookingId) return json({ error: 'bank_transfer_confirmation_failed' }, 503);
  try {
    await processConfirmedBooking(supabaseUrl, serviceKey, bookingId);
  } catch {
    // The deposit is already confirmed and the durable jobs remain queued.
    // Returning a retryable response lets PSI run the same idempotent action again.
    return json({ error: "booking_integrations_pending", bookingId, confirmed: true }, 503);
  }
  return json({ bookingId, confirmed: true, xeroStatus: confirmation.xeroStatus, receiptId: confirmation.receiptId });
});
