// Checklist Review (client request 2026-10-02): how much of their checklist
// each staff member finished on a day, and the same figure over a date range
// for the checklist part of their grade. Server only.

import { itemMatchesDate } from "@/lib/checklistSchedule";
import { checklistVisibleToStaff, getUserChecklistRoles } from "@/lib/dailyChecklistVisibility";
import { roleLabel, STAFF_PORTAL_ROLES } from "@/lib/roles";
import { EMPLOYED_WHERE } from "@/lib/employment";
import { isCenterOpenOn } from "@/lib/centerSettings";

export const REVIEW_ROLES = ["TEACHER", ...STAFF_PORTAL_ROLES, "COACH"];

export const REVIEW_STATUSES = [
  { value: "COMPLETE", label: "Complete" },
  { value: "IN_PROGRESS", label: "In Progress" },
  { value: "NOT_STARTED", label: "Not Started" },
  { value: "ABSENT", label: "Absent" },
  { value: "NO_CHECKLIST", label: "No Checklist" },
  { value: "NOT_SCHEDULED", label: "Not Scheduled" },
  { value: "CLOSED", label: "Center Closed" },
];

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Shift dates are saved at UTC midnight of the day. A center that uses the
 * shift schedule (any shift within two weeks) grades staff only on the days
 * they are on it (client sheet 15, row 3); centers that don't use it are
 * graded as before.
 */
async function shiftDays(prisma, { centerId, userIds, fromKey, toKey }) {
  const from = dbDay(fromKey);
  const to = new Date(dbDay(toKey).getTime() + DAY_MS);
  const [usesShifts, shifts] = await Promise.all([
    prisma.shiftSchedule.count({
      where: { centerId, date: { gte: new Date(from.getTime() - 14 * DAY_MS), lt: new Date(to.getTime() + 14 * DAY_MS) } },
    }),
    prisma.shiftSchedule.findMany({
      where: { centerId, userId: { in: userIds }, date: { gte: new Date(from.getTime() - DAY_MS / 2), lt: new Date(to.getTime() - DAY_MS / 2) } },
      select: { userId: true, date: true, position: true },
    }),
  ]);
  // Round to the nearest UTC midnight in case a shift was saved at local midnight.
  const keyOf = (d) => utcKey(new Date(Math.round(new Date(d).getTime() / DAY_MS) * DAY_MS));
  return { usesShifts: usesShifts > 0, shifts: shifts.map((s) => ({ ...s, key: keyOf(s.date) })) };
}

export function dayKey(date) {
  // new Date("2026-10-29") is UTC midnight, which is still Oct 28 on a server
  // west of UTC; that showed the previous day's checklist (client 2026-10-29).
  const match = typeof date === "string" && date.match(/^(\d{4}-\d{2}-\d{2})(?:$|T00:00:00(?:\.000)?Z$)/);
  if (match) return match[1];
  const d = new Date(date);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

/** DATE columns hold "YYYY-MM-DD" at UTC midnight. */
export function dbDay(key) {
  return new Date(`${key}T00:00:00.000Z`);
}

function utcKey(date) {
  return new Date(date).toISOString().slice(0, 10);
}

const CHECKLIST_INCLUDE = {
  items: { orderBy: [{ taskTime: "asc" }, { sortOrder: "asc" }] },
  classRoom: { select: { id: true, name: true } },
  classrooms: { include: { classRoom: { select: { id: true, name: true } } } },
  assignees: { select: { userId: true } },
};

async function loadCenterChecklists(prisma, centerId) {
  return prisma.dailyChecklist.findMany({
    where: { centerId, active: true },
    include: CHECKLIST_INCLUDE,
    orderBy: { title: "asc" },
  });
}

async function teacherClassMap(prisma, centerId, userIds) {
  const rows = await prisma.teacherClass.findMany({
    where: { teacherId: { in: userIds }, classRoom: { centerId } },
    select: { teacherId: true, classId: true },
  });
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.teacherId)) map.set(row.teacherId, []);
    map.get(row.teacherId).push(row.classId);
  }
  return map;
}

function roomsOf(checklist) {
  const rooms = (checklist.classrooms || []).map((c) => c.classRoom).filter(Boolean);
  if (!rooms.length && checklist.classRoom) rooms.push(checklist.classRoom);
  return rooms;
}

/**
 * The checklists a staff member is responsible for on a day. Teachers with
 * more than one fill out the one they picked (or, without a pick, the one
 * they ticked most, else the first); everyone else fills out all of them.
 */
function listsForDay({ member, checklists, teacherClassIds, key, choiceId, doneIds }) {
  const roles = getUserChecklistRoles(member);
  const due = checklists
    .filter((c) => checklistVisibleToStaff(c, { roles, userId: member.id, teacherClassIds }))
    .map((c) => ({ ...c, items: c.items.filter((item) => itemMatchesDate(item, key, c)) }))
    .filter((c) => c.items.length);
  // Teachers, and staff since client sheet 10-29 (11), row 55, pick one.
  const picksOne = roles.some((r) => r === "TEACHER" || STAFF_PORTAL_ROLES.includes(r));
  if (!picksOne || due.length < 2) return due;
  const chosen = due.find((c) => c.id === choiceId);
  if (chosen) return [chosen];
  const ticked = (c) => c.items.filter((item) => doneIds.has(item.id)).length;
  return [due.slice().sort((a, b) => ticked(b) - ticked(a))[0]];
}

function primaryRole(member) {
  const roles = getUserChecklistRoles(member);
  return roles[0] || member.role;
}

/**
 * One row per staff member for a center and day. With `userId`, only that
 * person, with their items and daily log entries (the View Details pop-up).
 */
const minutesOf = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

const clock = (minutes) => {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

/**
 * Approved time off on one day (server-local day [startOfDay, endOfDay)):
 * null, { whole: true }, or { whole: false, windows: [{ from, to }] } in
 * minutes of the day. Partial-day time off (client answer 2026-11-10, old
 * R50): the hours off count as absent and the checklist is graded only for
 * the hours worked, so tasks timed inside a window count neither way.
 */
export function timeOffOn(requests, startOfDay, endOfDay) {
  const windows = [];
  for (const t of requests || []) {
    const s = new Date(t.startDate);
    const e = new Date(t.endDate);
    if (s >= endOfDay || e < startOfDay) continue;
    const from = s <= startOfDay ? 0 : s.getHours() * 60 + s.getMinutes();
    const to = e.getTime() >= endOfDay.getTime() - 60000 ? 24 * 60 : e.getHours() * 60 + e.getMinutes();
    if (from === 0 && to >= 24 * 60) return { whole: true };
    windows.push({ from, to });
  }
  return windows.length ? { whole: false, windows } : null;
}

/** A task timed inside partial-day time off. */
export function duringTimeOff(item, off) {
  if (!off || off.whole) return false;
  const m = minutesOf(item.taskTime);
  return m !== null && off.windows.some((w) => m >= w.from && m < w.to);
}

export async function checklistReview(prisma, { centerId, date, userId = "" }) {
  const key = dayKey(date);
  const day = dbDay(key);
  const members = await prisma.user.findMany({
    where: {
      ...(userId ? { id: userId } : EMPLOYED_WHERE),
      centers: { some: { centerId } },
      OR: [{ role: { in: REVIEW_ROLES } }, { roles: { hasSome: REVIEW_ROLES } }],
    },
    select: { id: true, name: true, email: true, role: true, roles: true, staffDepartment: true, pictureUrl: true },
    orderBy: [{ name: "asc" }, { email: "asc" }],
  });
  const ids = members.map((m) => m.id);
  const center = await prisma.center.findUnique({ where: { id: centerId }, select: { careSchedule: true } });
  const closed = !isCenterOpenOn(center, key);
  const startOfDay = new Date(`${key}T00:00:00`);
  const endOfDay = new Date(startOfDay);
  endOfDay.setDate(endOfDay.getDate() + 1);

  const [checklists, classMap, choices, completions, notes, absences, timeOff, schedule] = await Promise.all([
    loadCenterChecklists(prisma, centerId),
    teacherClassMap(prisma, centerId, ids),
    prisma.dailyChecklistChoice.findMany({ where: { userId: { in: ids }, date: day }, select: { userId: true, checklistId: true } }),
    prisma.dailyChecklistCompletion.findMany({
      where: { completedById: { in: ids }, date: day, item: { checklist: { centerId } } },
      select: { itemId: true, completedById: true, completedAt: true, excused: true },
    }),
    prisma.dailyChecklistNote.findMany({
      where: { createdById: { in: ids }, date: day, checklist: { centerId } },
      select: { checklistId: true, createdById: true, notes: true, updatedAt: true },
    }),
    prisma.staffAttendance.findMany({
      where: { userId: { in: ids }, centerId, status: "ABSENT", date: { gte: startOfDay, lt: endOfDay } },
      select: { userId: true, notes: true },
    }),
    prisma.timeOffRequest.findMany({
      where: { userId: { in: ids }, centerId, status: "APPROVED", startDate: { lt: endOfDay }, endDate: { gte: startOfDay } },
      select: { userId: true, type: true, reason: true, startDate: true, endDate: true },
    }),
    shiftDays(prisma, { centerId, userIds: ids, fromKey: key, toKey: key }),
  ]);
  const shifts = schedule.shifts.filter((s) => s.key === key);

  const rows = members.map((member) => {
    const myTimeOff = timeOff.filter((t) => t.userId === member.id);
    const offToday = timeOffOn(myTimeOff, startOfDay, endOfDay);
    const partialOff = offToday && !offToday.whole ? offToday : null;
    const mine = completions.filter((c) => c.completedById === member.id);
    const doneAt = new Map(mine.filter((c) => !c.excused).map((c) => [c.itemId, c.completedAt]));
    const excusedIds = new Set(mine.filter((c) => c.excused).map((c) => c.itemId));
    const lists = listsForDay({
      member,
      checklists,
      teacherClassIds: classMap.get(member.id) || [],
      key,
      choiceId: choices.find((c) => c.userId === member.id)?.checklistId,
      doneIds: new Set(mine.map((c) => c.itemId)),
    });
    const items = lists.flatMap((c) =>
      c.items.map((item) => ({
        id: item.id,
        checklistId: c.id,
        checklistTitle: c.title,
        title: item.title,
        taskTime: item.taskTime,
        done: doneAt.has(item.id),
        excused: excusedIds.has(item.id),
        timeOff: duringTimeOff(item, partialOff),
        completedAt: doneAt.get(item.id) || null,
      })),
    );
    // Excused items and tasks during partial-day time off count neither way.
    const counted = items.filter((i) => !i.excused && !i.timeOff);
    const done = counted.filter((i) => i.done).length;
    const listIds = new Set(lists.map((c) => c.id));
    const myNotes = notes.filter((n) => n.createdById === member.id && listIds.has(n.checklistId) && n.notes.trim());
    const absence = absences.find((a) => a.userId === member.id);
    const off = offToday?.whole ? myTimeOff[0] : null;
    const absent = !!(absence || off);
    const partialNote = partialOff
      ? `Time off ${partialOff.windows.map((w) => `${clock(w.from)}–${w.to >= 24 * 60 ? "end of day" : clock(w.to)}`).join(", ")}`
      : "";
    const updates = [...items.map((i) => i.completedAt), ...myNotes.map((n) => n.updatedAt)].filter(Boolean).map((d) => new Date(d));
    const rooms = [...new Map(lists.flatMap(roomsOf).map((r) => [r.id, r])).values()];
    const role = primaryRole(member);
    const notScheduled = !closed && schedule.usesShifts && !shifts.some((s) => s.userId === member.id);
    const pct = counted.length && !closed && !notScheduled ? Math.round((done * 100) / counted.length) : null;
    return {
      id: member.id,
      name: member.name || member.email,
      email: member.email,
      pictureUrl: member.pictureUrl || null,
      role,
      position: shifts.find((s) => s.userId === member.id)?.position || member.staffDepartment || roleLabel(role),
      area: rooms.length ? rooms.map((r) => r.name).join(", ") : member.staffDepartment || roleLabel(role),
      classRoomIds: rooms.map((r) => r.id),
      checklistTitles: lists.map((c) => c.title),
      total: counted.length,
      done,
      pct,
      missing: counted.filter((i) => !i.done).map((i) => i.title),
      notes: absent
        ? [absence?.notes || (off ? `Time off${off.reason ? ` – ${off.reason}` : ""}` : "Absent")].filter(Boolean).join("; ")
        : [partialNote, ...myNotes.map((n) => n.notes)].filter(Boolean).join(" · "),
      lastUpdated: updates.length ? new Date(Math.max(...updates.map((d) => d.getTime()))) : null,
      status: closed ? "CLOSED" : notScheduled ? "NOT_SCHEDULED" : absent ? "ABSENT" : !items.length ? "NO_CHECKLIST" : done === counted.length ? "COMPLETE" : done ? "IN_PROGRESS" : "NOT_STARTED",
      ...(userId ? { items } : {}),
    };
  });

  if (!userId) return { date: key, rows };

  const logs = await prisma.activityLog.findMany({
    where: { recordedById: userId, createdAt: { gte: startOfDay, lt: endOfDay }, child: { centerId } },
    select: {
      id: true,
      type: true,
      details: true,
      notes: true,
      createdAt: true,
      child: { select: { id: true, firstName: true, lastName: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  return { date: key, row: rows[0] || null, logs };
}

/**
 * Share of due checklist items a staff member ticked over a date range, on
 * the days they worked (attendance that isn't Absent, else weekdays without
 * approved time off). Teachers count only the checklist they picked each day.
 */
/**
 * The day a range end stands for. Reports pass "YYYY-MM-DD" strings or
 * new Date("YYYY-MM-DD") (UTC midnight), which is the evening before on a
 * server west of UTC, so a Date at exactly UTC midnight is read as that UTC day.
 */
function rangeKey(value) {
  if (typeof value === "string") return dayKey(value);
  const d = new Date(value);
  if (d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0) return utcKey(d);
  return dayKey(d);
}

export async function checklistCompletionForRange(prisma, { userId, centerId, dateFrom, dateTo }) {
  const member = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true, roles: true } });
  if (!member) return { completedCount: 0, assignedCount: 0, pct: null };
  const from = new Date(dateFrom);
  const to = new Date(dateTo);
  const center = await prisma.center.findUnique({ where: { id: centerId }, select: { careSchedule: true } });
  const [checklists, classMap, choices, completions, attendance, timeOff, schedule] = await Promise.all([
    loadCenterChecklists(prisma, centerId),
    teacherClassMap(prisma, centerId, [userId]),
    prisma.dailyChecklistChoice.findMany({ where: { userId, date: { gte: dbDay(rangeKey(dateFrom)), lte: dbDay(rangeKey(dateTo)) } } }),
    prisma.dailyChecklistCompletion.findMany({
      where: { completedById: userId, date: { gte: dbDay(rangeKey(dateFrom)), lte: dbDay(rangeKey(dateTo)) }, item: { checklist: { centerId } } },
      select: { itemId: true, date: true, excused: true },
    }),
    prisma.staffAttendance.findMany({ where: { userId, centerId, date: { gte: from, lte: to } }, select: { date: true, status: true } }),
    prisma.timeOffRequest.findMany({
      where: { userId, centerId, status: "APPROVED", startDate: { lte: to }, endDate: { gte: from } },
      select: { startDate: true, endDate: true },
    }),
    shiftDays(prisma, { centerId, userIds: [userId], fromKey: rangeKey(dateFrom), toKey: rangeKey(dateTo) }),
  ]);
  const scheduledKeys = new Set(schedule.shifts.map((s) => s.key));
  const offOn = (key) => {
    const start = new Date(`${key}T00:00:00`);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return timeOffOn(timeOff, start, end);
  };

  let days;
  if (attendance.length) {
    days = [...new Set(attendance.filter((a) => a.status !== "ABSENT").map((a) => dayKey(a.date)))];
  } else {
    days = [];
    // Only whole-day time off removes the day; partial days are graded on the hours worked.
    const off = (d) => offOn(dayKey(d))?.whole;
    for (let d = new Date(from.getFullYear(), from.getMonth(), from.getDate()); d <= to && days.length < 400; d.setDate(d.getDate() + 1)) {
      if (d.getDay() !== 0 && d.getDay() !== 6 && !off(d)) days.push(dayKey(d));
    }
  }

  const doneByDay = new Map();
  const excusedByDay = new Map();
  for (const c of completions) {
    const key = utcKey(c.date);
    const byDay = c.excused ? excusedByDay : doneByDay;
    if (!byDay.has(key)) byDay.set(key, new Set());
    byDay.get(key).add(c.itemId);
  }
  let assigned = 0;
  let completed = 0;
  for (const key of days) {
    if (!isCenterOpenOn(center, key)) continue;
    if (schedule.usesShifts && !scheduledKeys.has(key)) continue;
    const doneIds = doneByDay.get(key) || new Set();
    const excusedIds = excusedByDay.get(key) || new Set();
    const lists = listsForDay({
      member,
      checklists,
      teacherClassIds: classMap.get(userId) || [],
      key,
      choiceId: choices.find((c) => utcKey(c.date) === key)?.checklistId,
      doneIds: new Set([...doneIds, ...excusedIds]),
    });
    const partialOff = offOn(key);
    if (partialOff?.whole) continue;
    for (const list of lists) {
      // Excused items and tasks during partial-day time off count neither way.
      const counted = list.items.filter((item) => !excusedIds.has(item.id) && !duringTimeOff(item, partialOff));
      assigned += counted.length;
      completed += counted.filter((item) => doneIds.has(item.id)).length;
    }
  }
  return { completedCount: completed, assignedCount: assigned, pct: assigned ? Math.round((completed * 100) / assigned) : null };
}
