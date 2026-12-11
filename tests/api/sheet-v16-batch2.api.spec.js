// @ts-check
// Client sheet 10-29 (15), second batch (the meal reports are covered in
// food-and-milestone-reports):
// - Checklist Review doesn't grade staff who aren't on the day's shift schedule;
// - a child moved into a room for today brings their red flags with them;
// - Character Highlights logged from the Character Guide show by name in reports.
const { test, expect } = require("@playwright/test");
const { PrismaClient } = require("@prisma/client");
const { loginAsAdmin, loginAsTeacher } = require("../helpers/auth");
const { apiGet, apiPost, apiDelete } = require("../helpers/api");

const prisma = new PrismaClient();

const pad = (n) => String(n).padStart(2, "0");
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

test.describe("Sheet v16 batch 2 @api", () => {
  test.describe.configure({ mode: "serial" });
  const stamp = Date.now();
  let center;
  const userIds = [];
  let otherRoom;
  let child;
  let logId;

  test.beforeAll(async ({ request }) => {
    const admin = await loginAsAdmin(request);
    center = await (await apiPost(request, "/api/v1/centers", { name: `QA Batch2 ${stamp}` }, admin)).json();
    for (const name of ["Scheduled", "Unscheduled"]) {
      const user = await prisma.user.create({
        data: { email: `qa-b2-${name.toLowerCase()}-${stamp}@example.com`, name: `${name} Teacher`, role: "TEACHER", roles: ["TEACHER"], employmentStatus: "CURRENTLY_EMPLOYED" },
      });
      await prisma.centerUser.create({ data: { userId: user.id, centerId: center.id, role: "TEACHER" } });
      userIds.push(user.id);
    }
    // Shift dates are saved at UTC midnight of the day.
    await prisma.shiftSchedule.create({
      data: { userId: userIds[0], centerId: center.id, date: new Date(`${today()}T00:00:00.000Z`), startTime: "08:00", endTime: "16:00" },
    });
  });

  test.afterAll(async ({ request }) => {
    if (logId) await prisma.activityLog.deleteMany({ where: { id: logId } });
    if (child) {
      await prisma.attendance.deleteMany({ where: { childId: child.id } });
      await prisma.child.deleteMany({ where: { id: child.id } });
    }
    if (otherRoom) await prisma.classRoom.deleteMany({ where: { id: otherRoom.id } });
    if (userIds.length) {
      await prisma.shiftSchedule.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.centerUser.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    if (center?.id) await apiDelete(request, `/api/v1/centers/${center.id}`, await loginAsAdmin(request));
    await prisma.$disconnect();
  });

  test("checklist review leaves out staff who aren't on the shift schedule", async ({ request }) => {
    const admin = await loginAsAdmin(request);
    const res = await apiGet(request, `/api/v1/checklist-review?centerId=${center.id}&date=${today()}`, admin);
    expect(res.status(), await res.text()).toBe(200);
    const { rows } = await res.json();
    const scheduled = rows.find((r) => r.id === userIds[0]);
    const unscheduled = rows.find((r) => r.id === userIds[1]);
    expect(unscheduled).toMatchObject({ status: "NOT_SCHEDULED", pct: null });
    expect(scheduled.status).not.toBe("NOT_SCHEDULED");
  });

  test("a child moved into a room for today shows in that room's flags", async ({ request }) => {
    const teacherUser = await prisma.user.findUnique({ where: { email: "teacher@demo.com" } });
    const link = await prisma.teacherClass.findFirst({ where: { teacherId: teacherUser.id }, include: { classRoom: true } });
    test.skip(!link, "the demo teacher has no classroom");
    const room = link.classRoom;
    otherRoom = await prisma.classRoom.create({ data: { name: `QA Home Room ${stamp}`, centerId: room.centerId } });
    child = await prisma.child.create({
      data: { firstName: "Flag", lastName: `Mover ${stamp}`, centerId: room.centerId, classRoomId: otherRoom.id, allergies: "Peanuts", birthDate: new Date("2023-01-01T00:00:00Z") },
    });
    const day = new Date();
    day.setHours(0, 0, 0, 0);
    await prisma.attendance.create({ data: { day, centerId: room.centerId, childId: child.id, classRoomId: room.id, checkedInAt: new Date() } });

    const teacher = await loginAsTeacher(request);
    const res = await apiGet(request, `/api/v1/child-flags?centerId=${room.centerId}&classRoomId=${room.id}&status=open`, teacher);
    expect(res.status(), await res.text()).toBe(200);
    const mine = (await res.json()).items.filter((f) => f.flagKey.includes(child.id));
    expect(mine.map((f) => f.flagKey)).toContain(`allergy:${child.id}`);
    expect(mine[0].classRoom.id).toBe(room.id);
  });

  test("a Character Guide highlight shows by name in the class report", async ({ request }) => {
    const teacherUser = await prisma.user.findUnique({ where: { email: "teacher@demo.com" } });
    const link = await prisma.teacherClass.findFirst({ where: { teacherId: teacherUser.id } });
    test.skip(!link, "the demo teacher has no classroom");
    const kid = await prisma.child.findFirst({ where: { classRoomId: link.classId } });
    test.skip(!kid, "the demo teacher's classroom has no children");
    const log = await prisma.activityLog.create({
      data: {
        childId: kid.id,
        recordedById: teacherUser.id,
        type: "CHARACTER_HIGHLIGHT",
        details: { characterHighlightType: `Kindness ${stamp}`, behaviorName: `Shares toys ${stamp}`, branchTitle: "Shared with a friend", reward: "Verbal praise" },
      },
    });
    logId = log.id;
    const admin = await loginAsAdmin(request);
    const res = await apiGet(request, `/api/v1/reports/class/${link.classId}`, admin);
    expect(res.status(), await res.text()).toBe(200);
    const report = await res.json();
    expect(report.characterHighlightTypes).toContainEqual({ value: `Kindness ${stamp}`, label: `Kindness ${stamp}` });
    expect(report.characterHighlights.find((e) => e.id === log.id)).toMatchObject({ type: `Kindness ${stamp}`, label: `Shares toys ${stamp}` });
  });
});
