// A small Stripe client over fetch (no SDK). Keys come from .env:
// STRIPE_SECRET_KEY (sk_test_… / sk_live_…) and, for the webhook,
// STRIPE_WEBHOOK_SECRET (whsec_…).
// CommonJS so the background jobs (server.js) can use it too.
const crypto = require("crypto");

const V2_VERSION = "2026-11-18.endive";

/** Tests can point this at a stand-in server; never in production. */
function apiBase() {
  if (process.env.NODE_ENV !== "production" && process.env.STRIPE_API_BASE) return process.env.STRIPE_API_BASE;
  return "https://api.stripe.com";
}

function stripeConfigured() {
  return /^sk_(test|live)_/.test(process.env.STRIPE_SECRET_KEY || "");
}

function stripeTestMode() {
  return String(process.env.STRIPE_SECRET_KEY || "").startsWith("sk_test_");
}

/** Stripe wants form fields: { a: { b: 1 } } -> "a[b]=1". */
function form(obj, prefix = "", out = new URLSearchParams()) {
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (typeof value === "object") form(value, name, out);
    else out.append(name, String(value));
  }
  return out;
}

async function call(method, path, body, { idempotencyKey, account } = {}) {
  return request(method, `${apiBase()}/v1${path}`, {
    body: body ? form(body).toString() : undefined,
    headers: {
      ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      // Acts on a center's own Stripe account instead of Ameris Solutions'.
      ...(account ? { "Stripe-Account": account } : {}),
    },
  });
}

/** Stripe's v2 API (connected accounts) takes JSON and needs a version. */
async function callV2(method, path, body, { idempotencyKey } = {}) {
  return request(method, `${apiBase()}/v2${path}`, {
    body: body ? JSON.stringify(body) : undefined,
    headers: {
      "Stripe-Version": V2_VERSION,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
  });
}

async function request(method, url, { headers, body }) {
  if (!stripeConfigured()) throw Object.assign(new Error("Online payment isn't set up yet."), { status: 503 });
  const res = await fetch(url, { method, headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, ...headers }, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Stripe error ${res.status}`);
    err.status = 502;
    err.stripe = data?.error;
    throw err;
  }
  return data;
}

const createCheckoutSession = (params, options) => call("POST", "/checkout/sessions", params, options);
const getCheckoutSession = (id) => call("GET", `/checkout/sessions/${encodeURIComponent(id)}?expand[]=payment_intent`);
// The idempotency key makes a repeat (return page + webhook) return the same object.
const createProduct = (params, idempotencyKey) => call("POST", "/products", params, { idempotencyKey });
const createSubscription = (params, idempotencyKey) => call("POST", "/subscriptions", params, { idempotencyKey });

// Parent payments, on a center's own account (src/lib/parentPayments.js).
const getPaymentSession = (id, account) => call("GET", `/checkout/sessions/${encodeURIComponent(id)}?expand[]=payment_intent.latest_charge`, null, { account });
const expireCheckoutSession = (id, account) => call("POST", `/checkout/sessions/${encodeURIComponent(id)}/expire`, {}, { account });
const listDisputes = (paymentIntentId, account) => call("GET", `/disputes?payment_intent=${encodeURIComponent(paymentIntentId)}&limit=10`, null, { account });
const createConnectedAccount = (params, idempotencyKey) => callV2("POST", "/core/accounts", params, { idempotencyKey });
const createOnboardingLink = (params) => callV2("POST", "/core/account_links", params);
const getConnectedAccount = (id) => call("GET", `/accounts/${encodeURIComponent(id)}`);

/**
 * Checks a webhook's Stripe-Signature header ("t=…,v1=…") against the raw
 * body. Returns the parsed event or null.
 */
function verifyWebhook(rawBody, header, secret = process.env.STRIPE_WEBHOOK_SECRET, toleranceSec = 300) {
  if (!secret || !header) return null;
  const parts = Object.fromEntries(
    String(header)
      .split(",")
      .map((p) => p.split("="))
      .filter((p) => p.length === 2),
  );
  const signatures = String(header)
    .split(",")
    .filter((p) => p.startsWith("v1="))
    .map((p) => p.slice(3));
  const t = Number(parts.t);
  if (!t || !signatures.length || Math.abs(Date.now() / 1000 - t) > toleranceSec) return null;
  const expected = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  const ok = signatures.some((s) => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
  if (!ok) return null;
  try {
    return JSON.parse(rawBody);
  } catch {
    return null;
  }
}

module.exports = {
  stripeConfigured,
  stripeTestMode,
  createCheckoutSession,
  getCheckoutSession,
  createProduct,
  createSubscription,
  getPaymentSession,
  expireCheckoutSession,
  listDisputes,
  createConnectedAccount,
  createOnboardingLink,
  getConnectedAccount,
  verifyWebhook,
};
