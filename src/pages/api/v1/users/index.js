import { adminUserScope, getSession, hasAccessToCenter } from "@/lib/auth";
import { accountIdForUser, isGlobalAdmin } from "@/lib/subscriberAccounts";
import { coachTeamUserIds, onCoachTeam } from "@/lib/coachTeam";
import prisma from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { pinStatusOf } from "@/lib/kioskPins";
import { normalizeMiddleInitial } from "@/lib/personNames";
import { EMPLOYED_WHERE } from "@/lib/employment";
import {
  hasEmployeeRole,
  normalizeRoles,
  normalizeStaffDepartment,
  primaryRoleFromRoles,
  STAFF_PORTAL_ROLES,
  userRoles,
  centerAssignableRoles,
} from "@/lib/roles";

const STAFF_ROLES = ["ADMIN", "TEACHER", ...STAFF_PORTAL_ROLES, "COACH"];

function parseOptionalDate(value) {
  if (value === null || value === undefined || value === "") return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function parseWeeklySchedules(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const raw of value) {
    const days = Array.isArray(raw?.daysOfWeek)
      ? [...new Set(raw.daysOfWeek.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))]
      : [];
    const startTime = String(raw?.startTime || "");
    const endTime = String(raw?.endTime || "");
    if (!days.length || !/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime)) continue;
    out.push({ daysOfWeek: days, startTime, endTime });
  }
  return out;
}

function sanitizeUser(user) {
  if (!user) return user;
  const { password, kioskCredential, ...safeUser } = user;
  safeUser.roles = userRoles(safeUser);
  safeUser.pinStatus = pinStatusOf(kioskCredential);
  return safeUser;
}

// Coaches and HR can list the currently employed staff of a center they
// belong to (names and roles only), e.g. to assign checklists or schedule
// shifts.
async function coachStaffList(req, res, session) {
  const centerId = String(req.query.centerId || "");
  if (!centerId || !(await hasAccessToCenter(session.user.id, centerId))) {
    return res.status(403).json({ error: "Forbidden" });
  }
  const requested = String(req.query.roles || req.query.role || "")
    .split(",")
    .map((value) => value.trim().toUpperCase())
    .filter((value) => STAFF_ROLES.includes(value));
  const roleFilter = requested.length ? requested : STAFF_ROLES;
  const users = await prisma.user.findMany({
    where: {
      centers: { some: { centerId } },
      ...EMPLOYED_WHERE,
      OR: [{ role: { in: roleFilter } }, { roles: { hasSome: roleFilter } }],
    },
    select: { id: true, name: true, email: true, role: true, roles: true, staffDepartment: true, pictureUrl: true },
    orderBy: [{ name: "asc" }, { email: "asc" }],
  });
  // A coach's staff pages (shift schedules, evaluations, training) list only
  // their Coaching Team. This branch is the one coaches reach, so the team
  // filter belongs here too (client 12-04: the shifts were filtered but every
  // employee's name still showed).
  const team = req.query.staffOnly === "true" ? await coachTeamUserIds(prisma, session) : null;
  return res.status(200).json(onCoachTeam(users, team).map((user) => ({ ...user, roles: userRoles(user) })));
}

export default async function handler(req, res) {
  const session = await getSession(req, res);
  if (["COACH", "HR_STAFF"].includes(session?.user.role) && req.method === "GET") {
    return coachStaffList(req, res, session);
  }
  if (!session || session.user.role !== "ADMIN") {
    return res.status(403).json({ error: "Only admins can manage users" });
  }

  if (req.method === "GET") {
    const { centerId, role, roles, staffOnly, employedOnly } = req.query || {};
    const parsedRoles = []
      .concat(roles || [])
      .flatMap((value) => String(value || "").split(","))
      .map((value) => value.trim().toUpperCase())
      .filter(Boolean);
    const requestedRole = typeof role === "string" ? role.trim().toUpperCase() : "";
    const roleFilter = parsedRoles.length
      ? parsedRoles
      : requestedRole
        ? [requestedRole]
        : staffOnly === "true"
          ? STAFF_ROLES
          : [];

    // Only people in the admin's own subscriber account.
    const where = { AND: [await adminUserScope(session.user.id)] };
    // Checklists, staff management and reports list only current employees.
    if (employedOnly === "true") Object.assign(where, EMPLOYED_WHERE);
    if (centerId) {
      where.centers = { some: { centerId: String(centerId) } };
    }
    if (roleFilter.length) {
      where.OR = [
        { role: { in: roleFilter } },
        { roles: { hasSome: roleFilter } },
      ];
    }

    const users = await prisma.user.findMany({
      where,
      include: { centers: true, children: true, weeklySchedules: true, kioskCredential: true },
      orderBy: [{ name: "asc" }, { email: "asc" }],
    });
    // Coaches pick only from their own team for staff lists (evaluations, training).
    const team = staffOnly === "true" ? await coachTeamUserIds(prisma, session) : null;
    return res.status(200).json(onCoachTeam(users, team).map(sanitizeUser));
  }

  if (req.method === "POST") {
    // Create new user
    const {
      email,
      name,
      password,
      role,
      roles,
      centerId,
      dob,
      hireDate,
      aboutMe,
      staffDepartment,
      pictureUrl,
      weeklySchedules,
      middleInitial,
    } = req.body;
    const normalizedEmail = normalizeEmail(email);
    const normalizedCenterId = centerId ? String(centerId).trim() : "";

    if (!normalizedEmail || !password) {
      return res.status(400).json({ error: "Email and password required" });
    }
    if (String(password).length < 8) {
      return res.status(400).json({ error: "Password must be at least 8 characters" });
    }
    // Required so kiosk sign-ins show all three initials on time sheets.
    const normalizedMiddleInitial = normalizeMiddleInitial(middleInitial);
    if (!normalizedMiddleInitial) {
      return res.status(400).json({ error: "Middle initial is required" });
    }
    const requestedRoles = normalizeRoles(roles || role, role || "PARENT");
    // Only a global admin can make another global admin.
    const assignedRoles = isGlobalAdmin(session.user) ? requestedRoles : centerAssignableRoles(requestedRoles);
    if (!assignedRoles.length) assignedRoles.push("PARENT");
    const primaryRole = primaryRoleFromRoles(assignedRoles, "PARENT");
    const centerRole = assignedRoles.includes("TEACHER")
      ? "TEACHER"
      : assignedRoles.includes("COACH")
        ? "COACH"
        : primaryRole;
    const isEmployee = hasEmployeeRole(assignedRoles);

    const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing)
      return res.status(409).json({ error: "Email already exists" });

    if (normalizedCenterId) {
      const center = await prisma.center.findUnique({
        where: { id: normalizedCenterId },
        select: { id: true },
      });
      if (!center || !(await hasAccessToCenter(session.user.id, normalizedCenterId))) {
        return res.status(400).json({ error: "Invalid centerId" });
      }
    }
    const subscriberAccountId = await accountIdForUser(session.user.id);

    const passwordHash = await bcrypt.hash(password, 10);
    const weeklyScheduleData = isEmployee ? parseWeeklySchedules(weeklySchedules) : [];
    try {
      const user = await prisma.user.create({
        data: {
          email: normalizedEmail,
          name: name ? String(name) : null,
          middleInitial: normalizedMiddleInitial,
          password: passwordHash,
          mustChangePassword: true,
          dob: isEmployee ? parseOptionalDate(dob) : null,
          hireDate: isEmployee ? parseOptionalDate(hireDate) : null,
          aboutMe: isEmployee && aboutMe ? String(aboutMe).slice(0, 5000) : null,
          staffDepartment: isEmployee ? normalizeStaffDepartment(staffDepartment) || null : null,
          pictureUrl: isEmployee && pictureUrl ? String(pictureUrl).slice(0, 2000) : null,
          role: primaryRole,
          roles: assignedRoles,
          ...(subscriberAccountId ? { subscriberAccountId } : {}),
          centers: normalizedCenterId
            ? {
                create: {
                  center: { connect: { id: normalizedCenterId } },
                  role: centerRole,
                },
              }
            : undefined,
          weeklySchedules: weeklyScheduleData.length ? { create: weeklyScheduleData } : undefined,
        },
        include: { centers: true, weeklySchedules: true, kioskCredential: true },
      });

      return res.status(201).json(sanitizeUser(user));
    } catch (e) {
      if (e?.code === "P2002") {
        return res.status(409).json({ error: "Email already exists" });
      }
      if (e?.code === "P2003" || e?.code === "P2025") {
        return res.status(400).json({ error: "Invalid centerId" });
      }
      console.error("Failed to create user", e);
      return res.status(500).json({ error: "Failed to create user" });
    }
  }

  res.setHeader("Allow", ["GET", "POST"]);
  res.status(405).end();
}
