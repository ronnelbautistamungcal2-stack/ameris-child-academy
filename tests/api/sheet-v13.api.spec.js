// @ts-check
// Client sheet 10-29 (13): unclicking an active goal on the assessment, the
// message groups for an admin who is also a parent, and a family's forms.
const { test, expect } = require("@playwright/test");
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
const { getAuthCookie, loginAsAdmin, loginAsParent } = require("../helpers/auth");
const { apiDelete, apiGet, apiPost, apiPut } = require("../helpers/api");

const prisma = new PrismaClient();
const stamp = Date.now();
const password = "Passw0rd!x";

test.describe("Sheet 10-29 (13) @api", () => {
  const userIds = [];
  const templateIds = [];
  let centerId;

  test.afterAll(async ({ request }) => {
    await prisma.formSubmission.deleteMany({ where: { templateId: { in: templateIds } } });
    await prisma.formTemplate.deleteMany({ where: { id: { in: templateIds } } });
    await prisma.childGuardian.deleteMany({ where: { guardianId: { in: userIds } } });
    await prisma.centerUser.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    if (centerId) await apiDelete(request, `/api/v1/centers/${centerId}`, await loginAsAdmin(request));
    await prisma.$disconnect();
  });

  test("row 3: an active goal clicked by mistake can be unclicked", async ({ request }) => {
    const admin = await loginAsAdmin(request);
    centerId = (await (await apiPost(request, "/api/v1/centers", { name: `QA Sheet13 ${stamp}` }, admin)).json()).id;
    const birthDate = new Date(Date.now() - 20 * 30.5 * 86400000).toISOString().slice(0, 10);
    const childId = (await (await apiPost(request, "/api/v1/children", { centerId, firstName: "Undo", lastName: "Kid", birthDate }, admin)).json()).id;
    const step = await (await apiPost(request, "/api/v1/lessons", { centerId, isStep: true, title: "Stacks two blocks", reference: "S13-1", subCategory: "Fine Motor", ageYears: 1, ageMonths: 6 }, admin)).json();

    // Clicked Not Started and sent to Progression Tracking as a goal.
    const generated = await apiPut(request, `/api/v1/sop/${childId}`, { mode: "assessment", levels: [{ stepId: step.id, level: "NOT_STARTED" }], generate: true }, admin);
    expect(generated.status(), await generated.text()).toBe(200);
    const progress = await prisma.progress.findFirst({ where: { childId, lessonId: step.id } });
    expect(progress?.active).toBe(true);

    // Unclicked: no level, and no longer a goal.
    const cleared = await apiPut(request, `/api/v1/sop/${childId}`, { mode: "assessment", levels: [{ stepId: step.id, level: "CLEAR" }] }, admin);
    expect(cleared.status(), await cleared.text()).toBe(200);
    const after = await (await apiGet(request, `/api/v1/sop/${childId}?view=assessment&all=1`, admin)).json();
    const row = (after.steps || []).find((s) => s.id === step.id);
    expect(row).toBeTruthy();
    expect(row.level).toBeNull();
    expect((await prisma.progress.findFirst({ where: { childId, lessonId: step.id } }))?.active).toBe(false);
  });

  test("sheet 15: unclicking Competency also drops the next step it brought in as a goal", async ({ request }) => {
    const admin = await loginAsAdmin(request);
    const birthDate = new Date(Date.now() - 20 * 30.5 * 86400000).toISOString().slice(0, 10);
    const childId = (await (await apiPost(request, "/api/v1/children", { centerId, firstName: "Chain", lastName: "Kid", birthDate }, admin)).json()).id;
    const next = await (await apiPost(request, "/api/v1/lessons", { centerId, isStep: true, title: "Stacks three blocks", reference: "S15-2", subCategory: "Fine Motor", ageYears: 1, ageMonths: 6 }, admin)).json();
    const first = await (await apiPost(request, "/api/v1/lessons", { centerId, isStep: true, title: "Stacks two blocks (chain)", reference: "S15-1", subCategory: "Fine Motor", ageYears: 1, ageMonths: 6 }, admin)).json();
    await prisma.lesson.update({ where: { id: first.id }, data: { nextStepId: next.id } });
    await prisma.lesson.update({ where: { id: next.id }, data: { priorStepId: first.id } });

    const generated = await apiPut(request, `/api/v1/sop/${childId}`, { mode: "assessment", levels: [{ stepId: first.id, level: "COMPETENCY" }], generate: true }, admin);
    expect(generated.status(), await generated.text()).toBe(200);
    expect((await prisma.progress.findFirst({ where: { childId, lessonId: next.id } }))?.active).toBe(true);

    const cleared = await apiPut(request, `/api/v1/sop/${childId}`, { mode: "assessment", levels: [{ stepId: first.id, level: "CLEAR" }] }, admin);
    expect(cleared.status(), await cleared.text()).toBe(200);
    expect((await prisma.progress.findFirst({ where: { childId, lessonId: first.id } }))?.active).toBe(false);
    expect((await prisma.progress.findFirst({ where: { childId, lessonId: next.id } }))?.active).toBe(false);
  });

  test("row 9: an admin who is also a parent gets the groups, including All Users", async ({ request }) => {
    const demoAdmin = await prisma.user.findUnique({ where: { email: "admin@demo.com" } });
    const center = await prisma.center.findFirst({ where: { name: "Demo Center" } });
    const user = await prisma.user.create({
      data: {
        email: `adminparent-${stamp}@team-test.local`, name: `Admin Parent ${stamp}`, password: await bcrypt.hash(password, 10),
        role: "ADMIN", roles: ["ADMIN", "PARENT"], subscriberAccountId: demoAdmin?.subscriberAccountId || null,
        centers: { create: { centerId: center.id, role: "ADMIN" } },
      },
    });
    userIds.push(user.id);
    const cookies = await getAuthCookie(request, user.email, password);
    const groups = await (await apiGet(request, `/api/v1/messages/audiences?centerId=${center.id}`, cookies)).json();
    const byKey = Object.fromEntries(groups.map((g) => [g.key, g]));
    expect(byKey.ALL_PARENTS?.count).toBeGreaterThan(0);
    expect(byKey.ALL_TEACHERS?.count).toBeGreaterThan(0);
    // All Users = staff + admins + parents, each once.
    expect(byKey.ALL_USERS?.count).toBeGreaterThanOrEqual(Math.max(byKey.ALL_PARENTS.count, byKey.ALL_STAFF.count));
    expect(byKey.ALL_USERS.count).toBeLessThanOrEqual(byKey.ALL_PARENTS.count + byKey.ALL_STAFF.count + byKey.ALL_ADMINS.count);
  });

  test("row 11: a parent sees the other parent's upload for their child", async ({ request }) => {
    const parent = await prisma.user.findUnique({ where: { email: "parent@demo.com" } });
    const kid = await prisma.child.findFirst({ where: { OR: [{ parentId: parent.id }, { guardians: { some: { guardianId: parent.id } } }] } });
    const other = await prisma.user.create({
      data: { email: `coparent-${stamp}@team-test.local`, name: `Co Parent ${stamp}`, password: await bcrypt.hash(password, 10), role: "PARENT", roles: ["PARENT"], subscriberAccountId: parent.subscriberAccountId },
    });
    userIds.push(other.id);
    await prisma.childGuardian.create({ data: { childId: kid.id, guardianId: other.id } });

    const admin = await loginAsAdmin(request);
    const created = await apiPost(request, "/api/v1/forms/templates", { title: `QA Co-parent ${stamp}`, targetRole: "PARENT", assignmentType: "CHILD", active: true, requiresRenewal: true, renewalPeriodDays: 30, centerId: kid.centerId }, admin);
    expect(created.status(), await created.text()).toBe(201);
    const template = await created.json();
    templateIds.push(template.id);

    const otherCookies = await getAuthCookie(request, other.email, password);
    const sent = await apiPost(request, "/api/v1/forms/submissions", { templateId: template.id, childId: kid.id, data: { notes: "Filled in" }, certification: { agreed: true, signedName: "Co Parent" } }, otherCookies);
    expect(sent.status(), await sent.text()).toBe(201);

    const mine = await (await apiGet(request, "/api/v1/forms/submissions", await loginAsParent(request))).json();
    expect(mine.some((s) => s.templateId === template.id && s.childId === kid.id)).toBe(true);
  });
});
