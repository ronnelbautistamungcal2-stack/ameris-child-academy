import { getSession } from "@/lib/auth";
import { paymentError, syncOnlinePayment } from "@/lib/parentPayments";
import prisma from "@/lib/prisma";

/**
 * POST /api/v1/billing/online-payments/:id
 * The parent is back from Stripe: checks the payment and says how it went.
 */
export default async function handler(req, res) {
  const session = await getSession(req, res);
  if (!session) return res.status(401).json({ error: "Unauthorized" });
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).end();
  }
  const row = await prisma.onlinePayment.findUnique({ where: { id: String(req.query.id) }, include: { invoice: { select: { parentId: true } } } });
  if (!row || row.invoice.parentId !== session.user.id) return res.status(404).json({ error: "Payment not found" });
  try {
    const synced = await syncOnlinePayment(row);
    return res.status(200).json({ status: synced.status, amountCents: synced.amountCents, method: synced.methodLabel });
  } catch (err) {
    const { status, error } = paymentError(err);
    return res.status(status).json({ error });
  }
}
