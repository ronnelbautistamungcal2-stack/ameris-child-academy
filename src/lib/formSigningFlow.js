import crypto from "crypto";
import prisma from "@/lib/prisma";
import { buildParentLinkedChildWhere, getLinkedParentIds, linkedParentAccountsInclude } from "@/lib/child-parent-links";
import { CERTIFICATION_STATEMENT, buildCertification } from "@/lib/formCertification";
import {
  ESIGN_CONSENT,
  readTemplatePdf,
  requestIp,
  saveSignedPdf,
  sha256,
  stampSignedPdf,
  validateSigning,
} from "@/lib/formSigning";

// Saving a parent's signature, and making the signed PDF once every signer
// has signed. Signer 1 is whoever signs first; when the form needs both
// parents, the other parent signs the same record as signer 2.

const childName = (c) => (c ? [c.firstName, c.lastName].filter(Boolean).join(" ") : "");

function signatureRow(user, order, checked, req, typedName) {
  return {
    signerId: user.id,
    signerOrder: order,
    signedName: String(typedName || user.name || user.email || "").slice(0, 120),
    signerEmail: String(user.email || "").slice(0, 200),
    method: checked.method,
    image: checked.image,
    values: checked.values,
    consentText: `${ESIGN_CONSENT} ${CERTIFICATION_STATEMENT}`,
    ipAddress: requestIp(req),
    userAgent: String(req.headers["user-agent"] || "").slice(0, 300) || null,
    signedAt: new Date(),
  };
}

async function makeSignedPdf({ template, submissionId, child, signatures, layout = template.signLayout, expectSha256 = null }) {
  const source = await readTemplatePdf(template);
  if (expectSha256 && sha256(source) !== expectSha256) {
    throw Object.assign(new Error("The center replaced this form's PDF after the first parent signed, so it can't be finished. Ask the center to send it again."), { status: 409 });
  }
  const center = template.centerId ? await prisma.center.findUnique({ where: { id: template.centerId }, select: { name: true } }) : null;
  const sourceSha256 = sha256(source);
  const pdf = await stampSignedPdf({
    source,
    layout,
    signatures,
    audit: {
      formTitle: template.title,
      centerName: center?.name || "",
      childName: childName(child),
      submissionId,
      sourceSha256,
      certification: CERTIFICATION_STATEMENT,
      completedAt: new Date(),
    },
  });
  const file = await saveSignedPdf(pdf);
  return { signedPdfFile: file, signedPdfSha256: sha256(pdf), sourcePdfSha256: sourceSha256 };
}

function failure(e) {
  if (e?.status) return { status: e.status, body: { error: e.message } };
  console.error("Form signing failed:", e);
  return { status: 500, body: { error: "The form couldn't be signed. Please try again." } };
}

/** The first signature on a new submission. */
export async function signFormSubmission({ req, user, template, childId, data, expiresAt, signing }) {
  const checked = validateSigning(template.signLayout, 1, signing);
  if (checked.error) return { status: 400, body: { error: checked.error } };
  const both = template.signersRequired === 2;
  const id = crypto.randomUUID();
  const row = signatureRow(user, 1, checked, req, data?.certification?.signedName);
  try {
    const child = childId ? await prisma.child.findUnique({ where: { id: childId }, select: { firstName: true, lastName: true } }) : null;
    const pdf = both ? {} : await makeSignedPdf({ template, submissionId: id, child, signatures: [row] });
    // The second parent signs exactly what the first one saw.
    if (both) pdf.sourcePdfSha256 = sha256(await readTemplatePdf(template));
    if (both) data = { ...(data || {}), signLayout: template.signLayout };
    const created = await prisma.formSubmission.create({
      data: {
        id,
        templateId: template.id,
        submittedById: user.id,
        childId,
        data,
        expiresAt,
        status: both ? "AWAITING_SIGNATURE" : "SUBMITTED",
        ...pdf,
        signatures: { create: row },
      },
      include: { template: true, child: true, signatures: { select: { signerOrder: true, signedName: true, signerId: true, signedAt: true } } },
    });
    return { status: 201, body: created };
  } catch (e) {
    return failure(e);
  }
}

/** Parents who may sign as the second parent: linked to the child, or for a family form to the first signer's children. */
async function familyParentIds(submission) {
  if (submission.childId) {
    const child = await prisma.child.findUnique({ where: { id: submission.childId }, include: linkedParentAccountsInclude });
    return new Set(child ? getLinkedParentIds(child) : []);
  }
  const kids = await prisma.child.findMany({ where: buildParentLinkedChildWhere(submission.submittedById), include: linkedParentAccountsInclude });
  return new Set(kids.flatMap((k) => getLinkedParentIds(k)));
}

/** The second parent's signature; finishes the form. */
export async function addSecondSignature({ req, user, submissionId, signing, certification: input }) {
  const submission = await prisma.formSubmission.findUnique({
    where: { id: submissionId },
    include: { template: true, child: { select: { firstName: true, lastName: true } }, signatures: { orderBy: { signerOrder: "asc" } } },
  });
  if (!submission || user.role !== "PARENT") return { status: 404, body: { error: "Form not found" } };
  const family = await familyParentIds(submission);
  if (!family.has(user.id) && submission.submittedById !== user.id) return { status: 404, body: { error: "Form not found" } };
  if (submission.status !== "AWAITING_SIGNATURE" || submission.template.signersRequired !== 2) {
    return { status: 409, body: { error: "This form doesn't need another signature." } };
  }
  if (submission.signatures.some((s) => s.signerId === user.id)) {
    return { status: 409, body: { error: "You've already signed this form. The other parent signs next." } };
  }
  const certification = buildCertification(input, user);
  if (!certification) return { status: 400, body: { error: "Check the certification and type your name to sign the form" } };
  const layout = submission.data?.signLayout || submission.template.signLayout;
  const checked = validateSigning(layout, 2, signing);
  if (checked.error) return { status: 400, body: { error: checked.error } };
  const row = signatureRow(user, 2, checked, req, certification.signedName);
  try {
    const pdf = await makeSignedPdf({
      template: submission.template,
      submissionId,
      child: submission.child,
      signatures: [...submission.signatures, row],
      layout,
      expectSha256: submission.sourcePdfSha256,
    });
    const updated = await prisma.$transaction(async (tx) => {
      await tx.formSignature.create({ data: { ...row, submissionId } });
      const done = await tx.formSubmission.updateMany({ where: { id: submissionId, status: "AWAITING_SIGNATURE" }, data: { status: "SUBMITTED", ...pdf } });
      if (!done.count) throw Object.assign(new Error("This form doesn't need another signature."), { status: 409 });
      return tx.formSubmission.findUnique({
        where: { id: submissionId },
        include: { template: true, child: true, signatures: { select: { signerOrder: true, signedName: true, signerId: true, signedAt: true } } },
      });
    });
    return { status: 200, body: updated };
  } catch (e) {
    if (e?.code === "P2002") return { status: 409, body: { error: "This form was just signed by someone else." } };
    return failure(e);
  }
}

/** May this user open the signed PDF? Admins of the template's account, and the family. */
export async function canOpenSignedForm(user, submission, ownsAccountDocument) {
  if (user.role === "ADMIN") return ownsAccountDocument(user.id, submission.template?.subscriberAccountId);
  if (user.role !== "PARENT") return false;
  if (submission.submittedById === user.id) return true;
  return (await familyParentIds(submission)).has(user.id);
}
