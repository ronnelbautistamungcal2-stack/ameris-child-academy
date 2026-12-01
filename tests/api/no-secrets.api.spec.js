// @ts-check
// API responses never carry password hashes or kiosk PIN material, even
// where a route includes whole user rows (classes' teachers, staff lists,
// activity "logged by"). Found on production while sizing /api/v1/activities.
const { test, expect } = require("@playwright/test");
const { PrismaClient } = require("@prisma/client");
const { loginAsAdmin, loginAsTeacher } = require("../helpers/auth");
const { apiGet } = require("../helpers/api");

const prisma = new PrismaClient();
const SECRET = /\$2[aby]\$\d\d\$|"pinCipher"|"pinLookup"/;

test.describe("No secrets in API responses @api", () => {
  let centerId;
  let classId;

  test.beforeAll(async () => {
    const center = await prisma.center.findFirst({ where: { name: "Demo Center" }, select: { id: true } });
    centerId = center.id;
    classId = (await prisma.classRoom.findFirst({ where: { centerId }, select: { id: true } }))?.id;
  });

  test.afterAll(async () => {
    await prisma.$disconnect();
  });

  test("staff lists, classes and activity logs leave out password hashes", async ({ request }) => {
    for (const cookies of [await loginAsAdmin(request), await loginAsTeacher(request)]) {
      const urls = [
        `/api/v1/classes?centerId=${centerId}`,
        `/api/v1/activities?centerId=${centerId}`,
        `/api/v1/teachers?centerId=${centerId}`,
        "/api/classes",
        "/api/activities",
        "/api/users",
        ...(classId ? [`/api/v1/classes/${classId}`] : []),
      ];
      for (const url of urls) {
        const res = await apiGet(request, url, cookies);
        expect(SECRET.test(await res.text()), url).toBe(false);
      }
    }
  });

  test("an activity log carries only the child and logger fields the pages show", async ({ request }) => {
    const admin = await loginAsAdmin(request);
    const rows = await (await apiGet(request, `/api/v1/activities?centerId=${centerId}`, admin)).json();
    test.skip(!rows.length, "No activity logs at the Demo Center");
    expect(Object.keys(rows[0].child).sort()).toEqual(["centerId", "classRoomId", "firstName", "id", "lastName"]);
    if (rows[0].recordedBy) expect(Object.keys(rows[0].recordedBy).sort()).toEqual(["email", "id", "name", "role"]);
  });

  test("the summary lesson list has what the pickers use and no goals", async ({ request }) => {
    const admin = await loginAsAdmin(request);
    const rows = await (await apiGet(request, `/api/v1/lessons?centerId=${centerId}&kind=lesson&fields=summary`, admin)).json();
    test.skip(!rows.length, "No lessons at the Demo Center");
    expect(rows[0]).toHaveProperty("lessonSlot");
    expect(rows[0]).toHaveProperty("title");
    expect(rows[0]).not.toHaveProperty("goals");
  });
});
