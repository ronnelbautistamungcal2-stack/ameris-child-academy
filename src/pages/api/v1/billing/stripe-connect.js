import { getSession } from "@/lib/auth";
import { billingAccess } from "@/lib/familyBilling";
import { getConnection, paymentError, requestOrigin, serializeConnection, startConnection } from "@/lib/parentPayments";
import prisma from "@/lib/prisma";

/**
 * The center's own Stripe account for parent payments. Admins only.
 * GET  /api/v1/billing/stripe-connect?centerId=[&refresh=1]  where it stands
 * POST /api/v1/billing/stripe-connect { centerId }  -> { url } of Stripe's setup page
 */
export default async function handler(req, res) {
  const session = await getSession(req, res);
  if (!session) return res.status(401).json({ error: "Unauthorized" });
  if (session.user.role !== "ADMIN") return res.status(403).json({ error: "Forbidden" });
  const centerId = String((req.method === "POST" ? req.body?.centerId : req.query.centerId) || "");
  if (!centerId) return res.status(400).json({ error: "centerId is required" });
  const access = await billingAccess(session.user, centerId);
  if (!access.ok) return res.status(access.status).json({ error: access.error });

  try {
    if (req.method === "GET") {
      return res.status(200).json(serializeConnection(await getConnection(centerId, { refresh: req.query.refresh === "1" })));
    }
    if (req.method === "POST") {
      const center = await prisma.center.findUnique({ where: { id: centerId }, select: { id: true, name: true, contactEmail: true } });
      if (!center) return res.status(404).json({ error: "Center not found" });
      const returnUrl = `${requestOrigin(req)}/admin/billing?centerId=${encodeURIComponent(centerId)}&stripe=return`;
      return res.status(200).json({ url: await startConnection({ center, user: session.user, returnUrl }) });
    }
  } catch (err) {
    const { status, error } = paymentError(err);
    return res.status(status).json({ error });
  }
  res.setHeader("Allow", ["GET", "POST"]);
  return res.status(405).end();
}
