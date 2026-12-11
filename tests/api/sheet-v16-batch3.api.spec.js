// @ts-check
// Client sheet 10-29 (15), third batch:
// - budgets with no classroom, typed-in categories, receipts, editing an
//   expense, and the Budget Spending report (rows 9-13);
// - the Actual Meals Served calendar (row 22);
// - student birthdays on the calendar, teachers only their own class (rows 24-25);
// - coaches editing activity logs (row 42);
// - parent notification topics (row 34).
const { test, expect } = require("@playwright/test");
const { Prisma, PrismaClient } = require("@prisma/client");
const { loginAsAdmin, loginAsCoach, loginAsParent, loginAsTeacher } = require("../helpers/auth");
const { apiGet, apiPost, apiPut, apiDelete } = require("../helpers/api");

const prisma = new PrismaClient();

const pad = (n) => String(n).padStart(2, "0");
const now = new Date();
const month = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
const monthStart = `${month}-01`;
const monthEnd = `${month}-${pad(new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate())}`;

test.describe("Sheet v16 batch 3 @api", () => {
  test.describe.configure({ mode: "serial" });
  const stamp = Date.now();
  let center;
  const childIds = [];
  const logIds = [];
  let parentUser;
  let savedTopics;

  test.beforeAll(async ({ request }) => {
    const admin = await loginAsAdmin(request);
    center = await (await apiPost(request, "/api/v1/centers", { name: `QA Batch3 ${stamp}` }, admin)).json();
    parentUser = await prisma.user.findUnique({ where: { email: "parent@demo.com" }, select: { id: true, notificationTopics: true } });
    savedTopics = parentUser.notificationTopics;
  });

  test.afterAll(async ({ request }) => {
    if (logIds.length) {
      await prisma.notification.deleteMany({ where: { recipientId: parentUser.id, type: "ACTIVITY_UPDATE", createdAt: { gte: new Date(stamp) } } });
      await prisma.activityLog.deleteMany({ where: { id: { in: logIds } } });
    }
    if (childIds.length) await prisma.child.deleteMany({ where: { id: { in: childIds } } });
    await prisma.user.update({ where: { id: parentUser.id }, data: { notificationTopics: savedTopics ?? Prisma.DbNull } });
    if (center?.id) {
      await prisma.classroomBudget.deleteMany({ where: { centerId: center.id } });
      await prisma.menuItem.deleteMany({ where: { centerId: center.id } });
      await apiDelete(request, `/api/v1/centers/${center.id}`, await loginAsAdmin(request));
    }
    await prisma.$disconnect();
  });

  test("a budget can have no classroom; expenses take typed categories, receipts and edits", async ({ request }) => {
    const admin = await loginAsAdmin(request);
    const body = { centerId: center.id, classRoomId: "NONE", period: "MONTH", startDate: monthStart, allocatedAmount: 500, autoRenew: false };
    const created = await apiPost(request, "/api/v1/classroom-budgets", body, admin);
    expect(created.status(), await created.text()).toBe(201);
    const budget = await created.json();
    expect(budget.classRoomId).toBeNull();
    // Only one no-classroom budget per period.
    expect((await apiPost(request, "/api/v1/classroom-budgets", body, admin)).status()).toBe(409);

    const add = await apiPost(
      request,
      `/api/v1/classroom-budgets/${budget.id}/expenses`,
      { description: "Zoo tickets", amount: 120, date: `${month}-05`, category: "  Field   Trips ", receipt: "/uploads/receipt.pdf", receiptFileName: "receipt.pdf" },
      admin,
    );
    expect(add.status(), await add.text()).toBe(201);
    const expense = await add.json();
    expect(expense).toMatchObject({ category: "Field Trips", receipt: "/uploads/receipt.pdf" });
    await apiPost(request, `/api/v1/classroom-budgets/${budget.id}/expenses`, { description: "Paper", amount: 30, date: `${month}-06`, category: "Supplies" }, admin);

    const edit = await apiPut(request, `/api/v1/classroom-budgets/${budget.id}/expenses/${expense.id}`, { amount: 100, description: "Zoo tickets (group rate)" }, admin);
    expect(edit.status(), await edit.text()).toBe(200);

    const list = await (await apiGet(request, `/api/v1/classroom-budgets?centerId=${center.id}&from=${monthStart}&to=${monthEnd}&classRoomId=NONE`, admin)).json();
    expect(list.budgets.map((b) => b.id)).toEqual([budget.id]);
    expect(list.budgets[0].spent).toBe(130);
    expect(list.categories).toEqual(expect.arrayContaining(["Field Trips", "Supplies", "Other"]));

    const report = await apiGet(request, `/api/v1/reports/budget-spending?centerId=${center.id}&from=${monthStart}&to=${monthEnd}`, admin);
    expect(report.status(), await report.text()).toBe(200);
    const data = await report.json();
    expect(data.totals).toEqual({ allocated: 500, spent: 130, remaining: 370 });
    expect(data.byCategory).toEqual([
      { category: "Field Trips", total: 100, count: 1 },
      { category: "Supplies", total: 30, count: 1 },
    ]);
    expect(data.budgets[0]).toMatchObject({ classroom: "No classroom", byCategory: { "Field Trips": 100, Supplies: 30 } });
  });

  test("the menu calendar shows the actual meals served with kind=SERVED", async ({ request }) => {
    const admin = await loginAsAdmin(request);
    const planned = await (await apiGet(request, `/api/v1/reports/menu-calendar?centerId=${center.id}&month=${month}`, admin)).json();
    const ageGroup = planned.ageGroup;
    const date = new Date(`${month}-10T00:00:00.000Z`);
    await prisma.menuItem.createMany({
      data: [
        { centerId: center.id, date, meal: "breakfast", ageGroup, component: "grains", item: "Toast", kind: "PLANNED" },
        { centerId: center.id, date, meal: "breakfast", ageGroup, component: "grains", item: "Bagel", kind: "SERVED" },
      ],
    });
    const served = await (await apiGet(request, `/api/v1/reports/menu-calendar?centerId=${center.id}&month=${month}&ageGroup=${ageGroup}&kind=SERVED&meal=breakfast`, admin)).json();
    expect(served.kind).toBe("SERVED");
    expect(served.meals.map((m) => m.key)).toEqual(["breakfast"]);
    expect(served.days[`${month}-10`].breakfast.map((l) => l.item)).toEqual(["Bagel"]);
    const plan = await (await apiGet(request, `/api/v1/reports/menu-calendar?centerId=${center.id}&month=${month}&ageGroup=${ageGroup}`, admin)).json();
    expect(plan.days[`${month}-10`].breakfast.map((l) => l.item)).toEqual(["Toast"]);
  });

  test("student birthdays: admins see the center, teachers only their classes; coaches edit logs; parents get the topics they chose", async ({ request }) => {
    const teacherUser = await prisma.user.findUnique({ where: { email: "teacher@demo.com" } });
    const link = await prisma.teacherClass.findFirst({ where: { teacherId: teacherUser.id }, include: { classRoom: true } });
    test.skip(!link, "the demo teacher has no classroom");
    const room = link.classRoom;
    const otherRoom = await prisma.classRoom.findFirst({ where: { centerId: room.centerId, id: { not: room.id }, teachers: { none: { teacherId: teacherUser.id } } } });
    const birthDate = new Date(Date.UTC(now.getFullYear() - 3, now.getMonth(), 15));
    const mine = await prisma.child.create({ data: { firstName: "Bday", lastName: `Mine ${stamp}`, centerId: room.centerId, classRoomId: room.id, birthDate, parentId: parentUser.id } });
    childIds.push(mine.id);
    let other = null;
    if (otherRoom) {
      other = await prisma.child.create({ data: { firstName: "Bday", lastName: `Other ${stamp}`, centerId: room.centerId, classRoomId: otherRoom.id, birthDate } });
      childIds.push(other.id);
    }
    const range = `from=${new Date(now.getFullYear(), now.getMonth(), 1).toISOString()}&to=${new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59).toISOString()}`;

    const adminCal = await (await apiGet(request, `/api/v1/calendar?centerId=${room.centerId}&${range}`, await loginAsAdmin(request))).json();
    const adminIds = adminCal.studentBirthdays.map((b) => b.user.id);
    expect(adminIds).toContain(mine.id);
    if (other) expect(adminIds).toContain(other.id);
    expect(adminCal.studentBirthdays.find((b) => b.user.id === mine.id)).toMatchObject({ age: 3, classRoom: { id: room.id } });

    const teacher = await loginAsTeacher(request);
    const teacherCal = await (await apiGet(request, `/api/v1/calendar?centerId=${room.centerId}&${range}`, teacher)).json();
    const teacherIds = teacherCal.studentBirthdays.map((b) => b.user.id);
    expect(teacherIds).toContain(mine.id);
    if (other) expect(teacherIds).not.toContain(other.id);

    // Parent topics: naps on, meals off.
    const parent = await loginAsParent(request);
    expect((await apiPut(request, "/api/v1/notifications/preferences", { type: "naps", enabled: true }, parent)).status()).toBe(200);
    expect((await apiPut(request, "/api/v1/notifications/preferences", { type: "meals", enabled: false }, parent)).status()).toBe(200);
    const prefs = await (await apiGet(request, "/api/v1/notifications/preferences", parent)).json();
    expect(prefs.find((p) => p.type === "naps")).toMatchObject({ enabled: true, topic: true });
    expect(prefs.find((p) => p.type === "meals")).toMatchObject({ enabled: false, topic: true });

    const nap = await (await apiPost(request, "/api/v1/activities", { childId: mine.id, type: "NAP", details: { start: "12:00" } }, teacher)).json();
    const meal = await (await apiPost(request, "/api/v1/activities", { childId: mine.id, type: "MEAL", details: { occasion: "LUNCH" } }, teacher)).json();
    logIds.push(nap.id, meal.id);
    const notes = await prisma.notification.findMany({ where: { recipientId: parentUser.id, type: "ACTIVITY_UPDATE", createdAt: { gte: new Date(stamp) } } });
    expect(notes.map((n) => n.metadata?.activityId)).toEqual([nap.id]);
    expect(notes[0]).toMatchObject({ title: "Nap for Bday", link: `/parent/children/${mine.id}` });

    // Coaches edit (and move the date of) logs at their centers.
    const coachUser = await prisma.user.findUnique({ where: { email: "coach@demo.com" }, select: { id: true } });
    const coachAtCenter = await prisma.centerUser.findFirst({ where: { userId: coachUser.id, centerId: room.centerId } });
    test.skip(!coachAtCenter, "the demo coach isn't at the teacher's center");
    const coach = await loginAsCoach(request);
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const edit = await apiPut(request, `/api/v1/activities/${nap.id}`, { notes: "Edited by coach", createdAt: yesterday }, coach);
    expect(edit.status(), await edit.text()).toBe(200);
    expect(await edit.json()).toMatchObject({ notes: "Edited by coach", isBackdated: true });
  });
});
