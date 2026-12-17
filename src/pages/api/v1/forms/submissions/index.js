import { getSession, hasAccessToCenter } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { buildParentLinkedChildWhere, getLinkedParentIds, isChildLinkedToParent, linkedParentAccountsInclude } from "@/lib/child-parent-links";
import { buildCertification } from "@/lib/formCertification";
import { signFormSubmission } from "@/lib/formSigningFlow";
import { isSignable } from "@/lib/formSigning";
import { accountOwnedWhere, ownsAccountDocument } from "@/lib/subscriberAccounts";

export default async function handler(req, res) {
  const session = await getSession(req, res);
  if (!session) return res.status(401).json({ error: "Unauthorized" });

  const user = session.user;

  if (req.method === "GET") {
    // Admins see every submission to their account's templates; everyone
    // else their own.
    let where =
      user.role === "ADMIN" ? { template: await accountOwnedWhere(user.id) } : { submittedById: user.id };
    if (user.role === "PARENT") {
      // A parent sees their family's forms too: the other parent's upload for
      // their child, or for the whole family, counts as done (client sheet
      // 10-29 (13), row 11: "still says not started" on the parent side).
      const kids = await prisma.child.findMany({ where: buildParentLinkedChildWhere(user.id), include: linkedParentAccountsInclude });
      const familyParents = [...new Set([user.id, ...kids.flatMap((k) => getLinkedParentIds(k))])];
      where = {
        OR: [
          { submittedById: user.id },
          ...(kids.length ? [{ childId: { in: kids.map((k) => k.id) } }] : []),
          { childId: null, submittedById: { in: familyParents } },
        ],
      };
    }

    const subs = await prisma.formSubmission.findMany({
      where,
      include: {
        template: true,
        child: true,
        submittedBy: { select: { id: true, email: true, role: true, name: true } },
        signatures: { select: { signerOrder: true, signedName: true, signerId: true, signedAt: true }, orderBy: { signerOrder: "asc" } },
      },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    // signedByMe: a two-parent form waits on the other parent, not this one.
    return res.status(200).json(subs.map((sub) => ({ ...sub, signedByMe: sub.signatures.some((x) => x.signerId === user.id) })));
  }

  if (req.method === "POST") {
    const { templateId, childId, data } = req.body || {};
    if (!templateId) {
      return res.status(400).json({ error: "templateId is required" });
    }

    const template = await prisma.formTemplate.findUnique({ where: { id: templateId } });
    if (!template || !template.active || !(await ownsAccountDocument(user.id, template.subscriberAccountId))) {
      return res.status(404).json({ error: "Form template not found" });
    }

    if (user.role !== template.targetRole && user.role !== "ADMIN") {
      return res.status(403).json({ error: "Forbidden" });
    }

    if (template.centerId && user.role !== "PARENT") {
      const ok = await hasAccessToCenter(user.id, template.centerId);
      if (!ok) return res.status(403).json({ error: "Forbidden" });
    }

    if (childId) {
      const child = await prisma.child.findUnique({
        where: { id: childId },
        include: { guardians: { select: { guardianId: true } } },
      });
      if (!child) return res.status(404).json({ error: "Child not found" });
      if (user.role === "PARENT" && !isChildLinkedToParent(child, user.id)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      if (user.role !== "PARENT" && !(await hasAccessToCenter(user.id, child.centerId))) {
        return res.status(403).json({ error: "Forbidden" });
      }
      if (user.role !== "ADMIN" && template.centerId && child.centerId !== template.centerId) {
        return res.status(400).json({ error: "Child is not in the template center" });
      }
    }

    let expiresAt = null;
    if (template.requiresRenewal && template.renewalPeriodDays) {
      expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + template.renewalPeriodDays);
    }

    // Parents certify and e-sign each form (client 36-01, D4); the server
    // stamps when and who.
    let stored = data ?? null;
    if (user.role === "PARENT") {
      const certification = buildCertification(req.body?.certification, user);
      if (!certification) {
        return res.status(400).json({ error: "Check the certification and type your name to sign the form" });
      }
      stored = { ...(data && typeof data === "object" ? data : {}), certification };
      // A form the center set up for signing is signed in the app.
      if (isSignable(template)) {
        const result = await signFormSubmission({ req, user, template, childId: childId || null, data: stored, expiresAt, signing: req.body?.signing });
        return res.status(result.status).json(result.body);
      }
    }

    const created = await prisma.formSubmission.create({
      data: {
        templateId,
        submittedById: user.id,
        childId: childId || null,
        data: stored,
        expiresAt,
      },
      include: { template: true, child: true },
    });
    return res.status(201).json(created);
  }

  res.setHeader("Allow", ["GET", "POST"]);
  res.status(405).end();
}
