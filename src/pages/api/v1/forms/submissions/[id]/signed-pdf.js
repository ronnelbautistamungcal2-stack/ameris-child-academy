import { getSession } from "@/lib/auth";
import { readSignedPdf } from "@/lib/formSigning";
import { canOpenSignedForm } from "@/lib/formSigningFlow";
import prisma from "@/lib/prisma";
import { ownsAccountDocument } from "@/lib/subscriberAccounts";

export const config = { api: { responseLimit: false } };

/**
 * GET /api/v1/forms/submissions/:id/signed-pdf[?download=1]
 * The e-signed PDF with its signature certificate: the center's admins and
 * the child's parents. Kept outside public/, so this is the only way in.
 */
export default async function handler(req, res) {
  const session = await getSession(req, res);
  if (!session) return res.status(401).json({ error: "Unauthorized" });
  if (req.method !== "GET") {
    res.setHeader("Allow", ["GET"]);
    return res.status(405).end();
  }
  const submission = await prisma.formSubmission.findUnique({
    where: { id: String(req.query.id) },
    include: { template: { select: { title: true, subscriberAccountId: true } }, child: { select: { firstName: true, lastName: true } } },
  });
  if (!submission || !(await canOpenSignedForm(session.user, submission, ownsAccountDocument))) {
    return res.status(404).json({ error: "Form not found" });
  }
  const file = submission.signedPdfFile ? await readSignedPdf(submission.signedPdfFile) : null;
  if (!file) return res.status(404).json({ error: "This form hasn't been signed by everyone yet." });

  const base = [submission.template?.title, submission.child?.firstName, submission.child?.lastName, "signed"]
    .filter(Boolean)
    .join(" ")
    .replace(/[^a-zA-Z0-9 ._-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Length", file.length);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `${req.query.download ? "attachment" : "inline"}; filename="${base || "signed-form"}.pdf"`);
  return res.status(200).send(file);
}
