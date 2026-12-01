// @ts-check
// Client sheet 10-29 (14): the child limit is the top of the paid pricing
// range (row 11) and the Menu Calendar report (row 14).
const { test, expect } = require("@playwright/test");
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
const { getAuthCookie, loginAsAdmin } = require("../helpers/auth");
const { apiGet } = require("../helpers/api");

const prisma = new PrismaClient();
const stamp = Date.now();
const password = "Passw0rd!x";

async function currentSet() {
  const sets = await prisma.pricingSet.findMany({ orderBy: [{ effectiveDate: "desc" }, { createdAt: "desc" }] });
  const today = new Date().toISOString().slice(0, 10);
  return sets.find((s) => s.effectiveDate.toISOString().slice(0, 10) <= today) || sets[sets.length - 1] || null;
}

test.describe("Sheet 10-29 (14) @api", () => {
  const ids = { account: "", center: "", user: "", menu: [] };

  test.afterAll(async () => {
    if (ids.menu.length) await prisma.menuItem.deleteMany({ where: { id: { in: ids.menu } } });
    if (ids.user) {
      await prisma.centerUser.deleteMany({ where: { userId: ids.user } });
      await prisma.user.deleteMany({ where: { id: ids.user } });
    }
    if (ids.center) await prisma.center.deleteMany({ where: { id: ids.center } });
    if (ids.account) await prisma.subscriberAccount.deleteMany({ where: { id: ids.account } });
    await prisma.$disconnect();
  });

  test("row 11: a typed child limit allows up to the top of its pricing range", async ({ request }) => {
    const set = await currentSet();
    const range = (set?.data?.baseRanges || []).find((r) => r.to > r.from);
    test.skip(!range, "No pricing range with room above its start");
    const typed = range.from; // e.g. 11 on the 11-20 range
    const account = await prisma.subscriberAccount.create({
      data: { accountNumber: `C-Q${stamp % 1000000}`, name: `QA Range ${stamp}`, status: "ACTIVE", maxChildren: typed },
    });
    ids.account = account.id;
    const center = await prisma.center.create({ data: { name: `QA Range ${stamp}`, subscriberAccountId: account.id } });
    ids.center = center.id;
    const user = await prisma.user.create({
      data: {
        email: `range-${stamp}@team-test.local`, name: `Range Admin ${stamp}`, password: await bcrypt.hash(password, 10),
        role: "ADMIN", roles: ["ADMIN"], subscriberAccountId: account.id,
        centers: { create: { centerId: center.id, role: "ADMIN" } },
      },
    });
    ids.user = user.id;

    const cookies = await getAuthCookie(request, user.email, password);
    const summary = await (await apiGet(request, "/api/v1/account", cookies)).json();
    expect(summary.account.maxChildren).toBe(range.to);
  });

  test("row 14: the Menu Calendar lists the planned menu for one age group and month", async ({ request }) => {
    const admin = await loginAsAdmin(request);
    const center = await prisma.center.findFirst({ where: { name: "Demo Center" }, select: { id: true } });
    const first = await apiGet(request, `/api/v1/reports/menu-calendar?centerId=${center.id}&month=2031-02`, admin);
    expect(first.status(), await first.text()).toBe(200);
    const base = await first.json();
    expect(base.ageGroups.length).toBeGreaterThan(0);

    const date = new Date("2031-02-12T00:00:00Z");
    const make = (meal, ageGroup, component, item, kind = "PLANNED") =>
      prisma.menuItem.create({ data: { centerId: center.id, date, meal, ageGroup, component, item, kind } });
    const rows = await Promise.all([
      make("breakfast", base.ageGroup, "grains", `QA Toast ${stamp}`),
      make("breakfast", base.ageGroup, "milk", `QA Milk ${stamp}`),
      // What the kitchen served is not the posted menu.
      make("breakfast", base.ageGroup, "grains", `QA Served ${stamp}`, "SERVED"),
    ]);
    ids.menu.push(...rows.map((r) => r.id));

    const data = await (await apiGet(request, `/api/v1/reports/menu-calendar?centerId=${center.id}&month=2031-02&ageGroup=${base.ageGroup}`, admin)).json();
    const items = (data.days["2031-02-12"]?.breakfast || []).map((l) => l.item);
    expect(items).toEqual([`QA Milk ${stamp}`, `QA Toast ${stamp}`]); // meal pattern order: milk first

    expect((await apiGet(request, `/api/v1/reports/menu-calendar?centerId=${center.id}&month=nope`, admin)).status()).toBe(400);
  });
});
