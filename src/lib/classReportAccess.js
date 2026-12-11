// Which classrooms a user may open a Class Performance Report for (server only).

import { accessibleCenterIds } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { hasAnyRole, signedInAs } from "@/lib/roles";
import { ACTIVE_TEACHER_LINK } from "@/lib/employment";

export const CLASS_REPORT_ROLES = ["ADMIN", "COACH", "STUDENT_SUPPORT", "TEACHER"];

/** Prisma `where` for the classrooms the user can report on, or null. */
export async function classReportScope(sessionUser) {
  const user = signedInAs(sessionUser);
  if (hasAnyRole(user, ["ADMIN"])) {
    // Only the admin's own subscriber account (null = no account, all).
    const ids = await accessibleCenterIds(user.id);
    return ids ? { centerId: { in: ids } } : {};
  }
  if (hasAnyRole(user, ["COACH", "STUDENT_SUPPORT"])) {
    // null: someone who is also an admin with no subscriber account, who
    // reaches every center (e.g. an admin signed in as Coach or Student Support).
    const ids = await accessibleCenterIds(user.id);
    return ids ? { centerId: { in: ids } } : {};
  }
  if (hasAnyRole(user, ["TEACHER"])) return { teachers: { some: { teacherId: user.id } } };
  return null;
}

export async function findReportableClass(user, classRoomId) {
  const scope = await classReportScope(user);
  if (!scope) return null;
  return prisma.classRoom.findFirst({
    where: { id: String(classRoomId), ...scope },
    select: {
      id: true,
      name: true,
      centerId: true,
      teachers: { where: ACTIVE_TEACHER_LINK, select: { teacher: { select: { name: true, email: true } } } },
    },
  });
}
