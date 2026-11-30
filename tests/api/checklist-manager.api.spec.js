// @ts-check
const { test, expect } = require("@playwright/test");
const { PrismaClient } = require("@prisma/client");
const { demoAccountId } = require("../helpers/accounts");
const { loginAsAdmin, loginAsCoach, loginAsTeacher, loginAsKitchenStaff } = require("../helpers/auth");
const { apiDelete, apiGet, apiPost, apiPut } = require("../helpers/api");

const prisma = new PrismaClient();

function todayKey() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

// Phase 6 checklist changes on a throwaway center: coaches manage checklists,
// one copy per assignee, "No Classroom", the Log Activity gate, a teacher's
// chosen checklist, Checklist Review and the kitchen shopping list.
test.describe("Checklist Manager, checklists and review @api", () => {
  test.describe.configure({ mode: "serial" });
  const today = todayKey();
  let center;
  let room;
  let teacher;
  let kitchen;
  let coach;
  let teamRows = [];

  test.beforeAll(async () => {
    [teacher, kitchen, coach] = await Promise.all(
      ["teacher@demo.com", "kitchen@demo.com", "coach@demo.com"].map((email) => prisma.user.findUnique({ where: { email } })),
    );
    center = await prisma.center.create({
      data: { subscriberAccountId: await demoAccountId(prisma),
        name: `QA Checklist Phase6 ${Date.now()}`,
        // Open every day, so today is graded even on a weekend (closed days get no grade).
        careSchedule: Object.fromEntries(
          ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].map((day) => [
            day,
            { open: true, start: "07:30", end: "16:45" },
          ]),
        ),
        meals: {
          breakfast: { provided: true, catered: false },
          amSnack: { provided: true, catered: false },
          lunch: { provided: true, catered: true },
          pmSnack: { provided: false, catered: false },
          dinner: { provided: false, catered: false },
          eveningSnack: { provided: false, catered: false },
        },
      },
    });
    await prisma.centerUser.createMany({
      data: [
        { userId: teacher.id, centerId: center.id, role: "TEACHER" },
        { userId: kitchen.id, centerId: center.id, role: "KITCHEN_STAFF" },
        { userId: coach.id, centerId: center.id, role: "COACH" },
      ],
    });
    room = await prisma.classRoom.create({ data: { centerId: center.id, name: "QA Toddlers" } });
    await prisma.teacherClass.create({ data: { teacherId: teacher.id, classId: room.id } });
    // A coach sees only their Coaching Team (client sheet 10-29 (13), row 6).
    teamRows = await Promise.all([teacher, kitchen].map((staff) => prisma.coachTeamMember.create({ data: { coachId: coach.id, staffId: staff.id } })));
  });

  test.afterAll(async ({ request }) => {
    await prisma.coachTeamMember.deleteMany({ where: { id: { in: teamRows.map((r) => r.id) } } });
    if (center) {
      if (room?.id) await prisma.teacherClass.deleteMany({ where: { classId: room.id } });
      const res = await apiDelete(request, `/api/v1/centers/${center.id}`, await loginAsAdmin(request));
      expect(res.status(), await res.text()).toBeLessThan(300);
    }
    await prisma.$disconnect();
  });

  test("a coach creates a checklist and each assignee gets their own copy", async ({ request }) => {
    const coachCookies = await loginAsCoach(request);
    const res = await apiPost(
      request,
      "/api/v1/daily-checklists",
      {
        centerId: center.id,
        title: "QA Shared",
        noClassroom: true,
        assignedUserIds: [teacher.id, kitchen.id],
        items: [{ title: "Wipe tables", taskTime: "09:00" }],
      },
      coachCookies,
    );
    expect(res.status(), await res.text()).toBe(201);
    const created = await res.json();
    expect(created.copyIds).toHaveLength(2);
    expect(created.noClassroom).toBe(true);
    expect(created.category).toBe("OTHER");

    const copies = await prisma.dailyChecklist.findMany({
      where: { id: { in: created.copyIds } },
      include: { assignees: true, items: true },
    });
    expect(copies.map((c) => c.assignees.map((a) => a.userId)).sort()).toEqual([[kitchen.id], [teacher.id]].sort());
    expect(copies.every((c) => c.items.length === 1 && c.noClassroom)).toBe(true);

    // Kitchen's tick does not show on the teacher's copy.
    const kitchenCookies = await loginAsKitchenStaff(request);
    const kitchenList = (await (await apiGet(request, `/api/v1/daily-checklists?centerId=${center.id}&date=${today}&staffUserId=${kitchen.id}`, kitchenCookies)).json()).find((c) => c.title === "QA Shared");
    expect((await apiPost(request, "/api/v1/daily-checklists/complete", { itemId: kitchenList.items[0].id, date: today }, kitchenCookies)).status()).toBe(200);
    const teacherCopy = copies.find((c) => c.assignees[0].userId === teacher.id);
    expect(await prisma.dailyChecklistCompletion.count({ where: { item: { checklistId: teacherCopy.id } } })).toBe(0);

    // Editing a copy to add a person splits again.
    const put = await apiPut(request, "/api/v1/daily-checklists", { id: teacherCopy.id, assignedUserIds: [teacher.id, coach.id] }, coachCookies);
    expect(put.status(), await put.text()).toBe(200);
    expect((await put.json()).copyIds).toHaveLength(2);
    expect(await prisma.dailyChecklistAssignee.count({ where: { checklistId: teacherCopy.id } })).toBe(1);
  });

  test("teachers cannot manage checklists and coaches only at their centers", async ({ request }) => {
    const teacherCookies = await loginAsTeacher(request);
    expect((await apiPost(request, "/api/v1/daily-checklists", { centerId: center.id, title: "Nope" }, teacherCookies)).status()).toBe(403);
    const other = await prisma.center.create({ data: { subscriberAccountId: await demoAccountId(prisma), name: `QA Other ${Date.now()}` } });
    try {
      const coachCookies = await loginAsCoach(request);
      expect((await apiPost(request, "/api/v1/daily-checklists", { centerId: other.id, title: "Nope" }, coachCookies)).status()).toBe(403);
    } finally {
      await prisma.center.delete({ where: { id: other.id } });
    }
  });

  test("Checklist Manager lists every checklist, whatever roles it's for", async ({ request }) => {
    // Client sheet 10-29, rows 63/69: a checklist for other roles vanished
    // from the manager. Roles decide whose own checklist page it's on, not
    // whether the manager shows it.
    const list = await prisma.dailyChecklist.create({ data: { centerId: center.id, title: "QA Teachers only", roles: ["TEACHER"] } });
    try {
      for (const cookies of [await loginAsAdmin(request), await loginAsCoach(request)]) {
        const managed = await (await apiGet(request, `/api/v1/daily-checklists?centerId=${center.id}&manage=1`, cookies)).json();
        expect(managed.map((c) => c.title)).toContain("QA Teachers only");
      }
      // A coach's own list still follows the roles.
      const own = await (await apiGet(request, `/api/v1/daily-checklists?centerId=${center.id}`, await loginAsCoach(request))).json();
      expect(own.map((c) => c.title)).not.toContain("QA Teachers only");
    } finally {
      await prisma.dailyChecklist.delete({ where: { id: list.id } });
    }
  });

  test("a coach can list a center's staff but not parents", async ({ request }) => {
    const coachCookies = await loginAsCoach(request);
    const res = await apiGet(request, `/api/v1/users?centerId=${center.id}&roles=TEACHER,PARENT`, coachCookies);
    expect(res.status()).toBe(200);
    const users = await res.json();
    expect(users.map((u) => u.id)).toEqual([teacher.id]);
    expect(users[0]).not.toHaveProperty("password");
  });

  test("an item linking to Log Activity can be ticked only after opening it", async ({ request }) => {
    const coachCookies = await loginAsCoach(request);
    const created = await (
      await apiPost(
        request,
        "/api/v1/daily-checklists",
        {
          centerId: center.id,
          title: "QA Log Gate",
          classRoomIds: [room.id],
          assignedUserIds: [teacher.id],
          items: [
            { title: "Log diapers", directLink: "/teacher/logs", taskTime: "10:00" },
            { title: "Other link", directLink: "/teacher/lessons", taskTime: "11:00" },
            { title: "Check the classroom", directLink: "/teacher/classroom", taskTime: "12:00" },
          ],
        },
        coachCookies,
      )
    ).json();
    const [logItem, otherItem, classroomItem] = created.items;
    const teacherCookies = await loginAsTeacher(request);

    const before = (await (await apiGet(request, `/api/v1/daily-checklists?centerId=${center.id}&date=${today}`, teacherCookies)).json()).find((c) => c.id === created.id);
    expect(before.items[0]).toMatchObject({ logActivityLink: true, logActivityVisited: false });
    expect(before.items[1].logActivityLink).toBe(false);

    expect((await apiPost(request, "/api/v1/daily-checklists/complete", { itemId: logItem.id, date: today }, teacherCookies)).status()).toBe(409);
    expect((await apiPost(request, "/api/v1/daily-checklists/visit", { itemId: otherItem.id }, teacherCookies)).status()).toBe(400);
    expect((await apiPost(request, "/api/v1/daily-checklists/visit", { itemId: logItem.id }, teacherCookies)).status()).toBe(200);
    expect((await apiPost(request, "/api/v1/daily-checklists/complete", { itemId: logItem.id, date: today }, teacherCookies)).status()).toBe(200);

    const after = (await (await apiGet(request, `/api/v1/daily-checklists?centerId=${center.id}&date=${today}`, teacherCookies)).json()).find((c) => c.id === created.id);
    expect(after.items[0].logActivityVisited).toBe(true);

    // My Classroom links work the same way (client sheet 10-29 (11), row 69).
    expect(before.items[2]).toMatchObject({ logActivityLink: true, logActivityVisited: false });
    const blocked = await apiPost(request, "/api/v1/daily-checklists/complete", { itemId: classroomItem.id, date: today }, teacherCookies);
    expect(blocked.status()).toBe(409);
    expect((await blocked.json()).error).toMatch(/My Classroom/);
    expect((await apiPost(request, "/api/v1/daily-checklists/visit", { itemId: classroomItem.id }, teacherCookies)).status()).toBe(200);
    expect((await apiPost(request, "/api/v1/daily-checklists/complete", { itemId: classroomItem.id, date: today }, teacherCookies)).status()).toBe(200);
  });

  test("a teacher's chosen checklist is the one Checklist Review counts", async ({ request }) => {
    const coachCookies = await loginAsCoach(request);
    const second = await (
      await apiPost(
        request,
        "/api/v1/daily-checklists",
        { centerId: center.id, title: "QA Second Room", classRoomIds: [room.id], assignedUserIds: [teacher.id], items: [{ title: "Sweep" }, { title: "Mop" }] },
        coachCookies,
      )
    ).json();
    const teacherCookies = await loginAsTeacher(request);
    const pick = await apiPut(request, "/api/v1/daily-checklists/choice", { date: today, checklistId: second.id }, teacherCookies);
    expect(pick.status(), await pick.text()).toBe(200);
    expect(await (await apiGet(request, `/api/v1/daily-checklists/choice?date=${today}`, teacherCookies)).json()).toEqual({ checklistId: second.id });

    const review = await apiGet(request, `/api/v1/checklist-review?centerId=${center.id}&date=${today}`, coachCookies);
    expect(review.status()).toBe(200);
    const rows = (await review.json()).rows;
    const teacherRow = rows.find((r) => r.id === teacher.id);
    expect(teacherRow).toMatchObject({ checklistTitles: ["QA Second Room"], total: 2, done: 0, status: "NOT_STARTED", area: "QA Toddlers" });
    expect(rows.find((r) => r.id === kitchen.id)).toMatchObject({ total: 1, done: 1, pct: 100, status: "COMPLETE" });

    // A coach marks the teacher's items from View Details.
    const detail = await (await apiGet(request, `/api/v1/checklist-review/${teacher.id}?centerId=${center.id}&date=${today}`, coachCookies)).json();
    expect(detail.row.items.map((i) => i.title)).toEqual(["Sweep", "Mop"]);
    expect(Array.isArray(detail.logs)).toBe(true);
    for (const item of detail.row.items) {
      expect((await apiPost(request, "/api/v1/daily-checklists/complete", { itemId: item.id, date: today, forUserId: teacher.id }, coachCookies)).status()).toBe(200);
    }
    const again = (await (await apiGet(request, `/api/v1/checklist-review?centerId=${center.id}&date=${today}`, coachCookies)).json()).rows;
    expect(again.find((r) => r.id === teacher.id)).toMatchObject({ done: 2, status: "COMPLETE" });

    // Excused (client sheet 2026-11-07): the item drops out of the total; a
    // teacher can't excuse their own items.
    const [sweep, mop] = detail.row.items;
    await apiPost(request, "/api/v1/daily-checklists/complete", { itemId: mop.id, date: today, undo: true, forUserId: teacher.id }, coachCookies);
    expect((await apiPost(request, "/api/v1/daily-checklists/complete", { itemId: mop.id, date: today, forUserId: teacher.id, excused: true }, coachCookies)).status()).toBe(200);
    const excused = (await (await apiGet(request, `/api/v1/checklist-review/${teacher.id}?centerId=${center.id}&date=${today}`, coachCookies)).json()).row;
    expect(excused).toMatchObject({ total: 1, done: 1, pct: 100, status: "COMPLETE", missing: [] });
    expect(excused.items.find((i) => i.id === mop.id)).toMatchObject({ excused: true, done: false });
    expect(excused.items.find((i) => i.id === sweep.id)).toMatchObject({ excused: false, done: true });
    await apiPost(request, "/api/v1/daily-checklists/complete", { itemId: mop.id, date: today, forUserId: teacher.id }, coachCookies);

    // Only admins and coaches can mark for someone else or open the review.
    expect((await apiPost(request, "/api/v1/daily-checklists/complete", { itemId: detail.row.items[0].id, date: today, forUserId: kitchen.id }, teacherCookies)).status()).toBe(403);
    expect((await apiGet(request, `/api/v1/checklist-review?centerId=${center.id}&date=${today}`, teacherCookies)).status()).toBe(403);
  });

  test("a coach's own checklist only shows what is assigned to them", async ({ request }) => {
    const coachCookies = await loginAsCoach(request);
    const res = await apiGet(request, `/api/v1/daily-checklists?centerId=${center.id}&date=${today}&staffUserId=${coach.id}`, coachCookies);
    expect(res.status()).toBe(200);
    const titles = (await res.json()).map((c) => c.title);
    expect(titles).toEqual(["QA Shared"]);
    // Someone else's checklist is still admin-only.
    expect((await apiGet(request, `/api/v1/daily-checklists?centerId=${center.id}&date=${today}&staffUserId=${teacher.id}`, coachCookies)).status()).toBe(403);
    expect((await apiGet(request, `/api/v1/daily-checklists?centerId=${center.id}&date=${today}&staffUserId=${teacher.id}`, await loginAsAdmin(request))).status()).toBe(200);
  });

  test("an admin who is also a teacher sees only Admin checklists on their own My Checklist", async ({ request }) => {
    // Client sheet 10-29 (11), rows 56/57: the admin's checklist didn't show,
    // and the teacher and other staff checklists did.
    const bcrypt = require("bcryptjs");
    const email = `qa-admin-teacher-${Date.now()}@checklist-test.local`;
    const admin = await prisma.user.create({
      data: { email, name: "QA Admin Teacher", password: await bcrypt.hash("Passw0rd!x", 10), role: "ADMIN", roles: ["ADMIN", "TEACHER", "OTHER_STAFF"] },
    });
    try {
      await prisma.centerUser.create({ data: { userId: admin.id, centerId: center.id, role: "ADMIN" } });
      await prisma.teacherClass.create({ data: { teacherId: admin.id, classId: room.id } });
      const coachCookies = await loginAsCoach(request);
      const make = (title, roles) =>
        apiPost(request, "/api/v1/daily-checklists", { centerId: center.id, title, roles, classRoomIds: [], assignedUserIds: [admin.id], items: [{ title: "Do it", taskTime: "09:00" }] }, coachCookies);
      for (const [title, roles] of [["QA Admin List", ["ADMIN"]], ["QA Teacher List", ["TEACHER"]], ["QA Other Staff List", ["OTHER_STAFF"]]]) {
        const res = await make(title, roles);
        expect(res.status(), await res.text()).toBe(201);
      }
      const { getAuthCookie } = require("../helpers/auth");
      const cookies = await getAuthCookie(request, email, "Passw0rd!x");
      const res = await apiGet(request, `/api/v1/daily-checklists?centerId=${center.id}&date=${today}&staffUserId=${admin.id}`, cookies);
      expect(res.status(), await res.text()).toBe(200);
      expect((await res.json()).map((c) => c.title).filter((t) => t.startsWith("QA ") && t.endsWith(" List"))).toEqual(["QA Admin List"]);
    } finally {
      await prisma.teacherClass.deleteMany({ where: { teacherId: admin.id } });
      await prisma.dailyChecklist.deleteMany({ where: { centerId: center.id, title: { in: ["QA Admin List", "QA Teacher List", "QA Other Staff List"] } } });
      await prisma.centerUser.deleteMany({ where: { userId: admin.id } });
      await prisma.user.delete({ where: { id: admin.id } }).catch(() => {});
    }
  });

  test("the kitchen shopping list counts next week's planned items and skips catered meals", async ({ request }) => {
    const start = new Date();
    start.setDate(start.getDate() + ((8 - start.getDay()) % 7 || 7));
    const key = (d) => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
    const monday = key(start);
    const tuesday = key(new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1));
    const day = (k) => new Date(`${k}T00:00:00.000Z`);
    await prisma.menuItem.createMany({
      data: [
        { centerId: center.id, date: day(monday), meal: "breakfast", ageGroup: "children", component: "fruit", item: "Apples" },
        { centerId: center.id, date: day(monday), meal: "breakfast", ageGroup: "infant-6-11", component: "fruit", item: "apples" },
        { centerId: center.id, date: day(tuesday), meal: "amSnack", ageGroup: "children", component: "fruit", item: "Apples" },
        { centerId: center.id, date: day(tuesday), meal: "lunch", ageGroup: "children", component: "protein", item: "Chicken" },
        { centerId: center.id, date: day(tuesday), meal: "breakfast", ageGroup: "children", component: "grain", item: "Toast", kind: "SERVED" },
      ],
    });
    const res = await apiGet(request, `/api/v1/menus/shopping-list?centerId=${center.id}`, await loginAsKitchenStaff(request));
    expect(res.status(), await res.text()).toBe(200);
    const body = await res.json();
    expect(body.start).toBe(monday);
    expect(body.items).toEqual([{ item: "Apples", meals: ["Breakfast", "AM Snack"], timesServed: 2 }]);
  });
});
