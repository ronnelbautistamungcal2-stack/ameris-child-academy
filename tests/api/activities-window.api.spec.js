// @ts-check
// A center's activity list covers the last 60 days unless a date is asked
// for; ?limit=N returns only the latest N (production 12-02: whole-history
// responses passed 4 MB, up to 63 MB).
const { test, expect } = require("@playwright/test");
const { PrismaClient } = require("@prisma/client");
const { loginAsAdmin } = require("../helpers/auth");
const { apiGet } = require("../helpers/api");

const prisma = new PrismaClient();

test.describe("Activity list window @api", () => {
  const ids = [];
  let centerId;
  let childId;

  test.beforeAll(async () => {
    const center = await prisma.center.findFirst({ where: { name: "Demo Center" }, select: { id: true } });
    centerId = center.id;
    childId = (await prisma.child.findFirst({ where: { centerId }, select: { id: true } })).id;
    const admin = await prisma.user.findUnique({ where: { email: "admin@demo.com" }, select: { id: true } });
    const day = 86400000;
    for (const [age, notes] of [[1, "qa-window-recent"], [2, "qa-window-recent-2"], [120, "qa-window-old"]]) {
      const row = await prisma.activityLog.create({
        data: { childId, type: "OTHER", notes, recordedById: admin.id, createdAt: new Date(Date.now() - age * day) },
      });
      ids.push(row.id);
    }
  });

  test.afterAll(async () => {
    await prisma.activityLog.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });

  test("a center's list leaves out logs older than 60 days unless a date is given", async ({ request }) => {
    const admin = await loginAsAdmin(request);
    const recent = await (await apiGet(request, `/api/v1/activities?centerId=${centerId}`, admin)).json();
    const notes = recent.map((a) => a.notes);
    expect(notes).toContain("qa-window-recent");
    expect(notes).not.toContain("qa-window-old");

    const from = new Date(Date.now() - 200 * 86400000).toISOString().slice(0, 10);
    const older = await (await apiGet(request, `/api/v1/activities?centerId=${centerId}&from=${from}`, admin)).json();
    expect(older.map((a) => a.notes)).toContain("qa-window-old");
  });

  test("one child's list keeps its history, and limit returns only the latest", async ({ request }) => {
    const admin = await loginAsAdmin(request);
    const all = await (await apiGet(request, `/api/v1/activities?childId=${childId}`, admin)).json();
    expect(all.map((a) => a.notes)).toContain("qa-window-old");

    const latest = await (await apiGet(request, `/api/v1/activities?childId=${childId}&limit=1`, admin)).json();
    expect(latest).toHaveLength(1);
    expect(new Date(latest[0].createdAt).getTime()).toBeGreaterThanOrEqual(new Date(all[0].createdAt).getTime());
  });
});
