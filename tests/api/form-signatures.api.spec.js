// @ts-check
// Parent e-signatures on a center's own PDF (plan 2026-12-02): the admin marks
// the boxes, parents sign in the app, the server stamps the PDF and adds a
// signature certificate page. One-parent and both-parent forms.
const { test, expect } = require("@playwright/test");
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
const fs = require("fs");
const path = require("path");
const { PDFDocument } = require("pdf-lib");
const { getAuthCookie, loginAsAdmin, loginAsParent } = require("../helpers/auth");
const { apiGet, apiPost, apiPatch } = require("../helpers/api");

const prisma = new PrismaClient();
const stamp = Date.now();
const pdfName = `qa-sign-${stamp}.pdf`;
const pdfPath = path.join(process.cwd(), "public", "uploads", pdfName);
const secondEmail = `qa-sign-second-${stamp}@example.com`;
const outsiderEmail = `qa-sign-outsider-${stamp}@example.com`;
const password = "SignTest!2026";
// A tiny real PNG (1x1 dark pixel) stands in for a drawn signature.
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const LAYOUT = {
  fields: [
    { id: "sig1", page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.05, kind: "SIGNATURE", signer: 1 },
    { id: "date1", page: 1, x: 0.45, y: 0.8, w: 0.15, h: 0.03, kind: "DATE", signer: 1 },
    { id: "allergy", page: 1, x: 0.1, y: 0.3, w: 0.4, h: 0.03, kind: "TEXT", label: "Allergies", required: true, signer: 1 },
    { id: "photo", page: 1, x: 0.1, y: 0.4, w: 0.03, h: 0.02, kind: "CHECKBOX", label: "Photos OK", signer: 1 },
    { id: "sig2", page: 1, x: 0.1, y: 0.88, w: 0.3, h: 0.05, kind: "SIGNATURE", signer: 2 },
    { id: "bogus", page: 1, x: 0.1, y: 0.1, w: 0.1, h: 0.1, kind: "NOT_A_KIND" },
  ],
};

test.describe("Form e-signatures @api", () => {
  const templateIds = [];
  const userIds = [];
  let kid = null;

  test.beforeAll(async () => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    fs.mkdirSync(path.dirname(pdfPath), { recursive: true });
    fs.writeFileSync(pdfPath, Buffer.from(await doc.save()));

    const parent = await prisma.user.findUnique({ where: { email: "parent@demo.com" } });
    kid = await prisma.child.findFirst({ where: { OR: [{ parentId: parent.id }, { guardians: { some: { guardianId: parent.id } } }] } });
    const hash = await bcrypt.hash(password, 10);
    const second = await prisma.user.create({
      data: { email: secondEmail, name: "Second Parent", password: hash, role: "PARENT", roles: ["PARENT"], guardianships: { create: { childId: kid.id, relationship: "Parent" } } },
    });
    const outsider = await prisma.user.create({ data: { email: outsiderEmail, name: "Outsider Parent", password: hash, role: "PARENT", roles: ["PARENT"] } });
    userIds.push(second.id, outsider.id);
  });

  test.afterAll(async () => {
    const subs = await prisma.formSubmission.findMany({ where: { templateId: { in: templateIds } }, select: { signedPdfFile: true } });
    for (const s of subs) if (s.signedPdfFile) fs.rmSync(path.join(process.cwd(), "storage", "signed-forms", s.signedPdfFile), { force: true });
    await prisma.formSubmission.deleteMany({ where: { templateId: { in: templateIds } } });
    await prisma.formTemplate.deleteMany({ where: { id: { in: templateIds } } });
    await prisma.childGuardian.deleteMany({ where: { guardianId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    fs.rmSync(pdfPath, { force: true });
    await prisma.$disconnect();
  });

  async function addForm(request, admin, body) {
    const res = await apiPost(
      request,
      "/api/v1/forms/templates",
      { targetRole: "PARENT", active: true, assignmentType: "CHILD", recipients: { childIds: [kid.id] }, centerId: kid.centerId, attachmentUrl: `/uploads/${pdfName}`, attachmentName: "Consent.pdf", ...body },
      admin,
    );
    expect(res.status(), await res.text()).toBe(201);
    const t = await res.json();
    templateIds.push(t.id);
    return t;
  }

  const signing = (values = {}) => ({ values, signature: { image: PNG, method: "DRAWN" }, localDate: new Date().toISOString().slice(0, 10) });
  const cert = (name) => ({ agreed: true, signedName: name });

  test("admin boxes are cleaned up; one parent signs and the PDF gets stamped", async ({ request }) => {
    const admin = await loginAsAdmin(request);
    const t = await addForm(request, admin, { title: `QA Sign One ${stamp}`, signLayout: LAYOUT, signersRequired: 1 });
    // Unknown kinds dropped; with one signer every box belongs to parent 1.
    expect(t.signersRequired).toBe(1);
    expect(t.signLayout.fields.map((f) => f.id)).toEqual(["sig1", "date1", "allergy", "photo", "sig2"]);
    expect(t.signLayout.fields.every((f) => f.signer === 1)).toBe(true);
    // Back to only parent 1's boxes for the rest of this test.
    const fixed = await apiPatch(request, `/api/v1/forms/templates/${t.id}`, { signLayout: { fields: LAYOUT.fields.filter((f) => f.signer === 1) } }, admin);
    expect(fixed.status(), await fixed.text()).toBe(200);

    const parent = await loginAsParent(request);
    const base = { templateId: t.id, childId: kid.id, certification: cert("Demo Parent") };
    // Missing signature, then a missing required box.
    let res = await apiPost(request, "/api/v1/forms/submissions", { ...base, signing: { values: { allergy: "None" } } }, parent);
    expect(res.status()).toBe(400);
    res = await apiPost(request, "/api/v1/forms/submissions", { ...base, signing: signing({}) }, parent);
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toContain("Allergies");
    // Without the certification, no signature either.
    res = await apiPost(request, "/api/v1/forms/submissions", { ...base, certification: { agreed: false, signedName: "" }, signing: signing({ allergy: "None" }) }, parent);
    expect(res.status()).toBe(400);

    res = await apiPost(request, "/api/v1/forms/submissions", { ...base, signing: signing({ allergy: "Peanuts", photo: true }) }, parent);
    expect(res.status(), await res.text()).toBe(201);
    const sub = await res.json();
    expect(sub.status).toBe("SUBMITTED");
    expect(sub.signedPdfFile).toMatch(/\.pdf$/);

    const row = await prisma.formSignature.findFirst({ where: { submissionId: sub.id } });
    expect(row.signedName).toBe("Demo Parent");
    expect(row.values).toMatchObject({ allergy: "Peanuts", photo: true });
    expect(row.values.date1).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);

    // The parent and the admin can open it; it has the form page plus the certificate page.
    for (const who of [parent, admin]) {
      const pdf = await apiGet(request, `/api/v1/forms/submissions/${sub.id}/signed-pdf`, who);
      expect(pdf.status()).toBe(200);
      expect(pdf.headers()["content-type"]).toBe("application/pdf");
      const doc = await PDFDocument.load(await pdf.body());
      expect(doc.getPageCount()).toBe(2);
    }
    const stored = await prisma.formSubmission.findUnique({ where: { id: sub.id } });
    expect(stored.sourcePdfSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.signedPdfSha256).toMatch(/^[0-9a-f]{64}$/);

    // Not for a parent outside the family, and not signed-out.
    const outsider = await getAuthCookie(request, outsiderEmail, password);
    expect((await apiGet(request, `/api/v1/forms/submissions/${sub.id}/signed-pdf`, outsider)).status()).toBe(404);
  });

  test("both parents sign: the first waits, the second finishes it, nobody signs twice", async ({ request }) => {
    const admin = await loginAsAdmin(request);
    const t = await addForm(request, admin, { title: `QA Sign Both ${stamp}`, signLayout: { fields: LAYOUT.fields.filter((f) => f.id !== "photo") }, signersRequired: 2 });
    expect(t.signersRequired).toBe(2);
    expect(t.signLayout.fields.find((f) => f.id === "sig2").signer).toBe(2);

    const parent = await loginAsParent(request);
    let res = await apiPost(request, "/api/v1/forms/submissions", { templateId: t.id, childId: kid.id, certification: cert("Demo Parent"), signing: signing({ allergy: "None" }) }, parent);
    expect(res.status(), await res.text()).toBe(201);
    const sub = await res.json();
    expect(sub.status).toBe("AWAITING_SIGNATURE");
    expect(sub.signedPdfFile).toBeNull();
    expect((await apiGet(request, `/api/v1/forms/submissions/${sub.id}/signed-pdf`, parent)).status()).toBe(404);

    // The first parent can't sign again as parent 2; an outsider can't sign at all.
    res = await apiPost(request, `/api/v1/forms/submissions/${sub.id}/sign`, { certification: cert("Demo Parent"), signing: signing() }, parent);
    expect(res.status()).toBe(409);
    const outsider = await getAuthCookie(request, outsiderEmail, password);
    res = await apiPost(request, `/api/v1/forms/submissions/${sub.id}/sign`, { certification: cert("Outsider"), signing: signing() }, outsider);
    expect(res.status()).toBe(404);

    // The list tells each parent whose turn it is.
    const second = await getAuthCookie(request, secondEmail, password);
    const mine = (await (await apiGet(request, "/api/v1/forms/submissions", parent)).json()).find((s) => s.id === sub.id);
    const theirs = (await (await apiGet(request, "/api/v1/forms/submissions", second)).json()).find((s) => s.id === sub.id);
    expect(mine.signedByMe).toBe(true);
    expect(theirs.signedByMe).toBe(false);

    res = await apiPost(request, `/api/v1/forms/submissions/${sub.id}/sign`, { certification: cert("Second Parent"), signing: signing() }, second);
    expect(res.status(), await res.text()).toBe(200);
    const done = await res.json();
    expect(done.status).toBe("SUBMITTED");
    expect(done.signatures.map((s) => s.signedName)).toEqual(["Demo Parent", "Second Parent"]);

    // Finished: no third signature, and both parents and the admin can open the PDF.
    res = await apiPost(request, `/api/v1/forms/submissions/${sub.id}/sign`, { certification: cert("Second Parent"), signing: signing() }, second);
    expect(res.status()).toBe(409);
    for (const who of [parent, second, admin]) {
      expect((await apiGet(request, `/api/v1/forms/submissions/${sub.id}/signed-pdf`, who)).status()).toBe(200);
    }
  });
});
