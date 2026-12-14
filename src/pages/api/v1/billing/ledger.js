import { getSession } from "@/lib/auth";
import { buildParentLinkedChildWhere } from "@/lib/child-parent-links";
import { INVOICE_INCLUDE, serializeInvoice } from "@/lib/familyBilling";
import { connectionStatus } from "@/lib/parentPayments";
import prisma from "@/lib/prisma";

/**
 * GET /api/v1/billing/ledger
 * The signed-in parent's billing (client mockup 09-01) in the shape the
 * Billing page reads: statements (one per invoice), payments, and whether
 * their center takes online payments.
 */
export default async function handler(req, res) {
  const session = await getSession(req, res);
  if (!session) return res.status(401).json({ error: "Unauthorized" });
  if (req.method !== "GET") {
    res.setHeader("Allow", ["GET"]);
    return res.status(405).end();
  }
  const invoices = (await prisma.billingInvoice.findMany({ where: { parentId: session.user.id }, include: INVOICE_INCLUDE, orderBy: { period: "desc" } }))
    .map(serializeInvoice)
    .filter((i) => i.charges.length);

  // Their children's centers too, so a family with no bill yet sees how to pay.
  const children = await prisma.child.findMany({ where: buildParentLinkedChildWhere(session.user.id), select: { centerId: true } });
  const centerIds = [...new Set([...invoices.map((i) => i.center.id), ...children.map((c) => c.centerId)].filter(Boolean))];
  const accounts = await prisma.centerStripeAccount.findMany({ where: { centerId: { in: centerIds } } });
  const ready = accounts.filter((a) => connectionStatus(a) === "READY");
  const readyCenters = new Set(ready.map((a) => a.centerId));

  const statements = invoices.map((inv) => {
    const names = [...new Set(inv.charges.map((c) => c.childName).filter(Boolean))];
    const descriptions = [...new Set(inv.charges.map((c) => c.description))];
    return {
      id: inv.id,
      invoiceId: inv.id,
      number: inv.number,
      date: inv.invoiceDate,
      dueDate: inv.dueDate,
      description: descriptions.length === 1 ? descriptions[0] : `${descriptions[0]} + ${descriptions.length - 1} more`,
      appliesTo: names.length ? names : "ALL",
      amountCents: inv.totalCents,
      balanceCents: inv.balanceCents,
      processingCents: inv.processingCents,
      payableCents: readyCenters.has(inv.center.id) ? inv.payableCents : 0,
      centerName: inv.center.name,
      status: inv.status === "PAID" ? "Paid" : inv.status === "PROCESSING" ? "Processing" : "Open",
      invoiceStatus: inv.status,
    };
  });
  const payments = invoices.flatMap((inv) => [
    ...inv.payments.map((p) => ({
      id: p.id,
      invoiceId: inv.id,
      date: p.paidAt,
      description: `Payment — ${inv.number}${p.method ? ` (${p.method})` : ""}${p.returnedCents ? `, $${(p.returnedCents / 100).toFixed(2)} returned` : ""}`,
      appliesTo: "ALL",
      amountCents: p.amountCents,
      status: p.returnedCents >= p.amountCents ? "Returned" : "Paid",
    })),
    ...inv.pendingPayments.map((p) => ({
      id: p.id,
      invoiceId: inv.id,
      date: p.createdAt,
      description: `Online payment — ${inv.number} (${p.method})`,
      appliesTo: "ALL",
      amountCents: p.amountCents,
      status: p.status === "FAILED" ? "Failed" : "Processing",
    })),
  ]);
  return res.status(200).json({ statements, payments, payOnline: ready.length > 0, payByBank: ready.some((a) => a.bankEnabled) });
}
