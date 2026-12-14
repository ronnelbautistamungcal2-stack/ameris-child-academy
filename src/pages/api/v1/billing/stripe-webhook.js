import { handleConnectEvent } from "@/lib/parentPayments";
import { verifyWebhook } from "@/lib/stripe";

// Stripe signs the raw body, so Next mustn't parse it.
export const config = { api: { bodyParser: false } };

async function rawBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * POST /api/v1/billing/stripe-webhook  (called by Stripe)
 * Events from the centers' own accounts: in Stripe, choose "Connected accounts"
 * for this endpoint. Its signing secret goes in STRIPE_CONNECT_WEBHOOK_SECRET.
 * The enrollment webhook (solutions/stripe-webhook) is a different one.
 */
export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).end();
  }
  const secret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
  if (!secret) return res.status(503).json({ error: "Webhook not set up" });
  const event = verifyWebhook(await rawBody(req), req.headers["stripe-signature"], secret);
  if (!event) return res.status(400).json({ error: "Bad signature" });
  try {
    await handleConnectEvent(event);
  } catch (err) {
    console.error("parent payment webhook", err?.stripe || err);
    return res.status(500).json({ error: "Try again" }); // Stripe retries
  }
  return res.status(200).json({ received: true });
}
