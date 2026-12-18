// @ts-check
// Form autofill (plan 2026-12-02): text boxes on a center's PDF can be linked
// to a child-profile detail, and "Find boxes with AI" suggests the boxes from
// the blank form. The AI part needs an app started against the Claude stand-in:
//   FORM_AI_API_BASE=http://127.0.0.1:12112 ANTHROPIC_API_KEY=mock   (app)
//   FORM_AI_MOCK=1                                                 (tests)
const { test, expect, request: requestFactory } = require("@playwright/test");
const { PrismaClient } = require("@prisma/client");
const fs = require("fs");
const path = require("path");
const { PDFDocument } = require("pdf-lib");
const { loginAsAdmin, loginAsParent } = require("../helpers/auth");
const { apiGet, apiPost } = require("../helpers/api");
const { createClaudeMock } = require("../helpers/claude-mock");

const prisma = new PrismaClient();
const stamp = Date.now();
const pdfName = `qa-autofill-${stamp}.pdf`;
const pdfPath = path.join(process.cwd(), "public", "uploads", pdfName);
// Any base64 will do: the stand-in never looks at the picture.
const JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";
const page1 = { page: 1, width: 850, height: 1100, image: JPEG, widgets: [{ name: "Child Name", type: "text", left: 200, top: 100, right: 600, bottom: 130 }] };

test.describe("Form autofill @api", () => {
  const templateIds = [];

  test.afterAll(async () => {
    await prisma.formTemplate.deleteMany({ where: { id: { in: templateIds } } });
    fs.rmSync(pdfPath, { force: true });
    await prisma.$disconnect();
  });

  test("text boxes keep a known profile detail; only admins reach the AI route", async ({ request }) => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    fs.mkdirSync(path.dirname(pdfPath), { recursive: true });
    fs.writeFileSync(pdfPath, Buffer.from(await doc.save()));
    const parentUser = await prisma.user.findUnique({ where: { email: "parent@demo.com" } });
    const kid = await prisma.child.findFirst({ where: { OR: [{ parentId: parentUser.id }, { guardians: { some: { guardianId: parentUser.id } } }] } });

    const admin = await loginAsAdmin(request);
    const res = await apiPost(
      request,
      "/api/v1/forms/templates",
      {
        title: `QA Autofill ${stamp}`,
        targetRole: "PARENT",
        active: true,
        assignmentType: "CHILD",
        recipients: { childIds: [kid.id] },
        centerId: kid.centerId,
        attachmentUrl: `/uploads/${pdfName}`,
        attachmentName: "Enrollment.pdf",
        signersRequired: 1,
        signLayout: {
          fields: [
            { id: "name", page: 1, x: 0.1, y: 0.1, w: 0.4, h: 0.03, kind: "TEXT", label: "Child", source: "childName" },
            { id: "dob", page: 1, x: 0.1, y: 0.2, w: 0.2, h: 0.03, kind: "TEXT", label: "DOB", source: "birthDate" },
            { id: "junk", page: 1, x: 0.1, y: 0.3, w: 0.2, h: 0.03, kind: "TEXT", label: "Other", source: "password" },
            { id: "sig", page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.05, kind: "SIGNATURE", source: "childName" },
          ],
        },
      },
      admin,
    );
    expect(res.status(), await res.text()).toBe(201);
    const t = await res.json();
    templateIds.push(t.id);
    const byId = Object.fromEntries(t.signLayout.fields.map((f) => [f.id, f]));
    expect(byId.name.source).toBe("childName");
    expect(byId.dob.source).toBe("birthDate");
    expect(byId.junk.source).toBeUndefined();
    expect(byId.sig.source).toBeUndefined();

    const parent = await loginAsParent(request);
    expect((await apiGet(request, "/api/v1/forms/detect-fields", parent)).status()).toBe(403);
    expect((await apiPost(request, "/api/v1/forms/detect-fields", { pages: [page1] }, parent)).status()).toBe(403);
    const signedOut = await requestFactory.newContext({ baseURL: test.info().project.use.baseURL });
    expect((await signedOut.get("/api/v1/forms/detect-fields")).status()).toBe(401);
    await signedOut.dispose();
    const status = await apiGet(request, "/api/v1/forms/detect-fields", admin);
    expect(status.status()).toBe(200);
    expect(typeof (await status.json()).enabled).toBe("boolean");
  });
});

test.describe("Find boxes with AI @api", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(process.env.FORM_AI_MOCK !== "1", "needs an app running against the Claude stand-in");
  const mock = createClaudeMock();
  /** @type {any} */ let admin;

  test.beforeAll(async ({ request }) => {
    await mock.listen();
    admin = await loginAsAdmin(request);
  });
  test.afterAll(async () => {
    await mock.close();
  });

  test("turns the AI's pixel boxes into checked e-signature boxes", async ({ request }) => {
    expect((await (await apiGet(request, "/api/v1/forms/detect-fields", admin)).json()).enabled).toBe(true);
    mock.state.reply = {
      fields: [
        { page: 1, kind: "TEXT", label: "Child's name", profileKey: "childName", signer: 1, left: 200, top: 100, right: 600, bottom: 130 },
        { page: 1, kind: "TEXT", label: "Anything else?", profileKey: "", signer: 1, left: 85, top: 550, right: 765, bottom: 583 },
        { page: 1, kind: "CHECKBOX", label: "Photos OK", profileKey: "childName", signer: 1, left: 85, top: 600, right: 105, bottom: 620 },
        { page: 1, kind: "SIGNATURE", label: "Parent/Guardian signature", profileKey: "", signer: 1, left: 85, top: 900, right: 425, bottom: 950 },
        { page: 1, kind: "DATE", label: "Date", profileKey: "", signer: 1, left: 500, top: 920, right: 640, bottom: 950 },
        { page: 1, kind: "SIGNATURE", label: "Parent/Guardian 2 signature", profileKey: "", signer: 2, left: 85, top: 980, right: 425, bottom: 1030 },
        // Dropped: a page that wasn't sent, and a box with no size.
        { page: 4, kind: "TEXT", label: "Ghost", profileKey: "", signer: 1, left: 10, top: 10, right: 100, bottom: 40 },
        { page: 1, kind: "TEXT", label: "Flat", profileKey: "", signer: 1, left: 10, top: 10, right: 100, bottom: 10 },
      ],
    };
    const res = await apiPost(request, "/api/v1/forms/detect-fields", { pages: [page1] }, admin);
    expect(res.status(), await res.text()).toBe(200);
    const body = await res.json();
    expect(body.count).toBe(6);
    expect(body.signersRequired).toBe(2);
    const [name, other, box, sig1, date, sig2] = body.layout.fields;
    expect(name).toMatchObject({ kind: "TEXT", source: "childName", page: 1, signer: 1 });
    expect(name.x).toBeCloseTo(200 / 850, 5);
    expect(name.y).toBeCloseTo(100 / 1100, 5);
    expect(name.w).toBeCloseTo(400 / 850, 5);
    expect(name.h).toBeCloseTo(30 / 1100, 5);
    expect(other.source).toBeUndefined();
    expect(box).toMatchObject({ kind: "CHECKBOX" });
    expect(box.source).toBeUndefined();
    expect(sig1).toMatchObject({ kind: "SIGNATURE", required: true, signer: 1 });
    expect(date).toMatchObject({ kind: "DATE", signer: 1 });
    expect(sig2).toMatchObject({ kind: "SIGNATURE", signer: 2 });

    // What went to the AI: the page image, the form-field positions and the
    // list of profile details; no child or family information.
    const sent = mock.state.requests.at(-1)?.body;
    expect(sent.model).toBe("claude-opus-5-5");
    expect(sent.output_config.format.type).toBe("json_schema");
    const content = sent.messages[0].content;
    expect(content.filter((b) => b.type === "image")).toHaveLength(1);
    expect(content.some((b) => b.type === "text" && b.text.includes('"Child Name": left 200, top 100, right 600, bottom 130'))).toBe(true);
    const parentUser = await prisma.user.findUnique({ where: { email: "parent@demo.com" }, select: { name: true, email: true } });
    const raw = JSON.stringify(sent);
    expect(raw).not.toContain(parentUser.email);
    if (parentUser.name) expect(raw).not.toContain(parentUser.name);
  });

  test("bad pages, AI errors and refusals get a plain message", async ({ request }) => {
    let res = await apiPost(request, "/api/v1/forms/detect-fields", { pages: [] }, admin);
    expect(res.status()).toBe(400);
    res = await apiPost(request, "/api/v1/forms/detect-fields", { pages: [{ ...page1, width: 5000 }] }, admin);
    expect(res.status()).toBe(400);
    res = await apiPost(request, "/api/v1/forms/detect-fields", { pages: [{ ...page1, image: "data:text/html;base64,PHA+" }] }, admin);
    expect(res.status()).toBe(400);
    res = await apiPost(request, "/api/v1/forms/detect-fields", { pages: Array.from({ length: 11 }, (_, i) => ({ ...page1, page: i + 1 })) }, admin);
    expect(res.status()).toBe(400);

    mock.state.reply = "not json";
    res = await apiPost(request, "/api/v1/forms/detect-fields", { pages: [page1] }, admin);
    expect(res.status()).toBe(502);
    expect((await res.json()).error).toContain("by hand");

    mock.state.reply = { fields: [] };
    mock.state.stopReason = "refusal";
    res = await apiPost(request, "/api/v1/forms/detect-fields", { pages: [page1] }, admin);
    expect(res.status()).toBe(502);
    mock.state.stopReason = "end_turn";

    mock.state.status = 500;
    res = await apiPost(request, "/api/v1/forms/detect-fields", { pages: [page1] }, admin);
    expect(res.status()).toBe(502);
    mock.state.status = 200;

    res = await apiPost(request, "/api/v1/forms/detect-fields", { pages: [page1] }, admin);
    expect(res.status()).toBe(200);
    expect((await res.json()).count).toBe(0);
  });
});
