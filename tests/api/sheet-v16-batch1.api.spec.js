// @ts-check
// Client sheet 10-29 (15), first batch:
// - staff who left drop off profiles, classroom teacher lists, calendar
//   birthdays and the Messages people search;
// - a coach's "Enter time off" can be excused or unexcused;
// - an IPP takes a typed review date instead of a schedule;
// - a lesson planner can run to 500 days.
const { test, expect } = require("@playwright/test");
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
const { loginAsAdmin, loginAsCoach, loginAsParent, loginAsStudentSupport, loginAsTeacher } = require("../helpers/auth");
const { apiGet, apiPost, apiDelete } = require("../helpers/api");

const prisma = new PrismaClient();

test.describe("Sheet v16 batch 1 @api", () => {
  test.describe.configure({ mode: "serial" });
  const stamp = Date.now();
  let leaver;
  let classRoomId;
  let centerId;
  let childId;
  let planId;
  const timeOffIds = [];

  test.beforeAll(async ({ request }) => {
    // A child the demo parent sees, and a teacher in that child's classroom
    // with a birthday this month.
    const parent = await loginAsParent(request);
    const kids = await (await apiGet(request, "/api/v1/children", parent)).json();
    const child = kids.find((k) => k.classRoomId) || kids[0];
    childId = child.id;
    const row = await prisma.child.findUnique({ where: { id: childId }, select: { classRoomId: true, centerId: true } });
    classRoomId = row.classRoomId;
    centerId = row.centerId;
    const now = new Date();
    leaver = await prisma.user.create({
      data: {
        email: `leaver-${stamp}@v16.local`,
        name: `Leaving Teacher ${stamp}`,
        password: await bcrypt.hash("Passw0rd!x", 10),
        role: "TEACHER",
        roles: ["TEACHER"],
        dob: new Date(Date.UTC(1990, now.getUTCMonth(), 15)),
        subscriberAccountId: (await prisma.center.findUnique({ where: { id: centerId }, select: { subscriberAccountId: true } })).subscriberAccountId,
        centers: { create: { centerId, role: "TEACHER" } },
      },
    });
    if (classRoomId) await prisma.teacherClass.create({ data: { teacherId: leaver.id, classId: classRoomId } });
  });

  test.afterAll(async ({ request }) => {
    const admin = await loginAsAdmin(request);
    if (planId) await apiDelete(request, `/api/v1/behavior-plans/${planId}`, admin);
    if (timeOffIds.length) await prisma.timeOffRequest.deleteMany({ where: { id: { in: timeOffIds } } });
    if (leaver) {
      await prisma.teacherClass.deleteMany({ where: { teacherId: leaver.id } });
      await prisma.centerUser.deleteMany({ where: { userId: leaver.id } });
      await prisma.user.delete({ where: { id: leaver.id } });
    }
    await prisma.$disconnect();
  });

  async function views(request) {
    const admin = await loginAsAdmin(request);
    const parent = await loginAsParent(request);
    const now = new Date();
    const from = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
    const to = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59).toISOString();
    const search = await (await apiGet(request, `/api/v1/users/search?q=${encodeURIComponent(`Leaving Teacher ${stamp}`)}`, admin)).json();
    const calendar = await (await apiGet(request, `/api/v1/calendar?centerId=${centerId}&from=${from}&to=${to}`, admin)).json();
    const kids = await (await apiGet(request, "/api/v1/children", parent)).json();
    const kid = kids.find((k) => k.id === childId);
    const classes = await (await apiGet(request, `/api/v1/classes?centerId=${centerId}`, admin)).json();
    const room = (Array.isArray(classes) ? classes : []).find((c) => c.id === classRoomId);
    return {
      inSearch: search.some((u) => u.id === leaver.id),
      inBirthdays: (calendar.birthdays || []).some((b) => b.user?.id === leaver.id),
      onChild: (kid?.classRoom?.teachers || []).some((t) => t.teacher?.id === leaver.id),
      inRoom: (room?.teachers || []).some((t) => t.teacher?.id === leaver.id || t.teacherId === leaver.id),
    };
  }

  test("a teacher who is no longer employed drops off every list", async ({ request }) => {
    const before = await views(request);
    expect(before).toEqual({ inSearch: true, inBirthdays: true, onChild: Boolean(classRoomId), inRoom: Boolean(classRoomId) });

    await prisma.user.update({ where: { id: leaver.id }, data: { employmentStatus: "QUIT" } });
    const after = await views(request);
    expect(after).toEqual({ inSearch: false, inBirthdays: false, onChild: false, inRoom: false });
  });

  test("a coach enters time off as excused or unexcused", async ({ request }) => {
    const coach = await loginAsCoach(request);
    const teacher = await prisma.user.findUnique({ where: { email: "teacher@demo.com" }, select: { id: true, centers: true } });
    const coachUser = await prisma.user.findUnique({ where: { email: "coach@demo.com" }, include: { centers: true } });
    const shared = coachUser.centers.map((c) => c.centerId).find((id) => teacher.centers.some((t) => t.centerId === id));
    const day = "2026-03-10";
    const body = (type) => ({
      centerId: shared,
      userId: teacher.id,
      type,
      startDate: new Date(`${day}T08:00:00`).toISOString(),
      endDate: new Date(`${day}T17:00:00`).toISOString(),
      reason: `qa-v16-${type}`,
    });
    for (const [type, stored] of [["EXCUSED", "PAID"], ["UNEXCUSED", "UNEXCUSED"]]) {
      const res = await apiPost(request, "/api/v1/time-off", body(type), coach);
      expect(res.status(), await res.text()).toBe(201);
      const row = await prisma.timeOffRequest.findFirst({ where: { reason: `qa-v16-${type}` }, orderBy: { createdAt: "desc" } });
      timeOffIds.push(row.id);
      expect(row.userId).toBe(teacher.id);
      expect(row.status).toBe("APPROVED");
      expect(row.type).toBe(stored);
    }
    // A teacher can't enter time off for someone else.
    const asTeacher = await loginAsTeacher(request);
    const refused = await apiPost(request, "/api/v1/time-off", { ...body("EXCUSED"), userId: coachUser.id }, asTeacher);
    expect(refused.status()).toBe(403);
  });

  test("an IPP takes a typed review date and a typed plan type", async ({ request }) => {
    const support = await loginAsStudentSupport(request);
    const res = await apiPost(request, "/api/v1/ipp", {
      childId,
      startDate: "2026-09-01",
      reviewDate: "2027-01-20",
      status: "ACTIVE",
      planType: "Our own plan type",
      focusArea: "",
      purpose: "qa-v16",
      measurableOutcomes: "",
      disciplinaryAction: "",
      goals: [{ title: "Says hello", domain: "Communication", targetDate: "2027-02-15", strategies: [{ kind: "STRATEGY", text: "Model it", role: "Teacher", frequency: "Daily" }] }],
    }, support);
    expect(res.status(), await res.text()).toBe(201);
    planId = (await res.json()).id;
    const full = await (await apiGet(request, `/api/v1/ipp/${planId}`, support)).json();
    expect(full.planType).toBe("Our own plan type");
    const next = new Date(full.nextReviewDate);
    expect([next.getFullYear(), next.getMonth() + 1, next.getDate()]).toEqual([2027, 1, 20]);
    expect(full.reviewSchedule).toBe("");
  });
});
