import { getSession } from "@/lib/auth";
import { parseAmountCents } from "@/lib/familyBilling";
import { paymentError, requestOrigin, startPayment } from "@/lib/parentPayments";
import prisma from "@/lib/prisma";

/**
 * POST /api/v1/billing/invoices/:id/pay { amount? }  -> { url } of Stripe's payment page
 * Only the parent on the invoice. No amount pays everything still owed.
 */
export default async function handler(req, res) {
  const session = await getSession(req, res);
  if (!session) return res.status(401).json({ error: "Unauthorized" });
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).end();
  }
  const invoice = await prisma.billingInvoice.findUnique({ where: { id: String(req.query.id) }, include: { center: { select: { name: true } } } });
  if (!invoice) return res.status(404).json({ error: "Invoice not found" });
  if (invoice.parentId !== session.user.id) return res.status(403).json({ error: "Only the parent on this invoice can pay it online" });
  let amountCents = null;
  if (req.body?.amount !== undefined && req.body.amount !== null) {
    amountCents = parseAmountCents(req.body.amount);
    if (!amountCents) return res.status(400).json({ error: "Enter the amount to pay" });
  }
  try {
    const { url } = await startPayment({ invoice, user: session.user, amountCents, backUrl: `${requestOrigin(req)}/parent/billing` });
    return res.status(200).json({ url });
  } catch (err) {
    const { status, error } = paymentError(err);
    return res.status(status).json({ error });
  }
}
