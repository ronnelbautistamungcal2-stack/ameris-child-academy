// @ts-check
// A coach's staff list (Shift Schedules, Evaluations) shows only their
// Coaching Team and themselves (client 12-04: the shifts were filtered, but
// every employee's name still showed, because coaches use their own branch of
// /api/v1/users).
const { test, expect } = require("@playwright/test");
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
const { getAuthCookie } = require("../helpers/auth");
const { apiGet } = require("../helpers/api");

const prisma = new PrismaClient();

test.describe("Coach staff list @api", () => {
  const teamRows = [];
  let outsider;
  let coach;
  let teacher;
  let centerId;

  test.beforeAll(async () => {
    coach = await prisma.user.findUnique({ where: { email: "coach@demo.com" }, include: { centers: true } });
    teacher = await prisma.user.findUnique({ where: { email: "teacher@demo.com" }, include: { centers: true } });
    const shared = coach.centers.map((c) => c.centerId).find((id) => teacher.centers.some((t) => t.centerId === id));
    centerId = shared || coach.centers[0]?.centerId;
    teamRows.push((await prisma.coachTeamMember.create({ data: { coachId: coach.id, staffId: teacher.id } })).id);
    // Someone at the same center who is NOT on the coach's team.
    outsider = await prisma.user.create({
      data: {
        email: `outsider-${Date.now()}@team-test.local`, name: "Outside Teacher", password: await bcrypt.hash("Passw0rd!x", 10),
        role: "TEACHER", roles: ["TEACHER"], subscriberAccountId: coach.subscriberAccountId,
        centers: { create: { centerId, role: "TEACHER" } },
      },
    });
  });

  test.afterAll(async () => {
    await prisma.coachTeamMember.deleteMany({ where: { id: { in: teamRows } } });
    if (outsider) {
      await prisma.centerUser.deleteMany({ where: { userId: outsider.id } });
      await prisma.user.delete({ where: { id: outsider.id } });
    }
    await prisma.$disconnect();
  });

  test("staffOnly lists only the coach's team and the coach", async ({ request }) => {
    const cookies = await getAuthCookie(request, "coach@demo.com", "coachpass");
    const all = await (await apiGet(request, `/api/v1/users?employedOnly=true&centerId=${centerId}`, cookies)).json();
    const team = await (await apiGet(request, `/api/v1/users?employedOnly=true&staffOnly=true&centerId=${centerId}`, cookies)).json();
    const ids = team.map((u) => u.id);
    expect(ids.every((id) => id === coach.id || id === teacher.id)).toBe(true);
    if (teacher.centers.some((c) => c.centerId === centerId)) expect(ids).toContain(teacher.id);
    expect(ids).not.toContain(outsider.id);
    // Without staffOnly (checklists and other pickers) the whole staff list stays.
    expect(all.map((u) => u.id)).toContain(outsider.id);
  });
});
