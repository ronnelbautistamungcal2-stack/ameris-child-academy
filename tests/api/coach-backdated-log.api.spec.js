// @ts-check
// Coaches can log a Daily Log entry for an earlier day; teachers still log for
// today only, and nobody can log in the future (client 2026-12-07).
const { test, expect } = require("@playwright/test");
const { PrismaClient } = require("@prisma/client");
const { getAuthCookie } = require("../helpers/auth");
const { apiPost } = require("../helpers/api");

const prisma = new PrismaClient();
const DAY = 86400000;

test.describe("Coach backdated Daily Log @api", () => {
  const notes = `qa-backdate-${Date.now()}`;
  let coachChildId;
  let teacherChildId;

  test.beforeAll(async () => {
    const coach = await prisma.user.findUnique({ where: { email: "coach@demo.com" }, include: { centers: true } });
    const coachChild = await prisma.child.findFirst({
      where: { centerId: { in: coach.centers.map((c) => c.centerId) } },
      select: { id: true },
    });
    coachChildId = coachChild.id;

    const teacher = await prisma.user.findUnique({ where: { email: "teacher@demo.com" }, select: { id: true } });
    const link = await prisma.teacherClass.findFirst({ where: { teacherId: teacher.id }, select: { classId: true } });
    const teacherChild = await prisma.child.findFirst({ where: { classRoomId: link.classId }, select: { id: true } });
    teacherChildId = teacherChild.id;
  });

  test.afterAll(async () => {
    await prisma.activityLog.deleteMany({ where: { notes } });
    await prisma.$disconnect();
  });

  test("a coach saves an entry for an earlier day, flagged as backdated", async ({ request }) => {
    const cookies = await getAuthCookie(request, "coach@demo.com", "coachpass");
    const createdAt = new Date(Date.now() - 3 * DAY).toISOString();
    const res = await apiPost(request, "/api/v1/activities", { childId: coachChildId, type: "OTHER", notes, createdAt }, cookies);
    expect(res.status()).toBe(201);
    const row = await prisma.activityLog.findFirst({ where: { notes, childId: coachChildId } });
    expect(row?.isBackdated).toBe(true);
    expect(Math.abs(new Date(row.createdAt).getTime() - new Date(createdAt).getTime())).toBeLessThan(1000);
  });

  test("a coach still cannot log in the future", async ({ request }) => {
    const cookies = await getAuthCookie(request, "coach@demo.com", "coachpass");
    const createdAt = new Date(Date.now() + 2 * DAY).toISOString();
    const res = await apiPost(request, "/api/v1/activities", { childId: coachChildId, type: "OTHER", notes, createdAt }, cookies);
    expect(res.status()).toBe(400);
  });

  test("a teacher's earlier-day entry is still refused", async ({ request }) => {
    const cookies = await getAuthCookie(request, "teacher@demo.com", "teacherpass");
    const createdAt = new Date(Date.now() - 3 * DAY).toISOString();
    const res = await apiPost(request, "/api/v1/activities", { childId: teacherChildId, type: "OTHER", notes, createdAt }, cookies);
    expect(res.status()).toBe(403);
    expect((await res.json()).error).toMatch(/today only/);
  });
});
