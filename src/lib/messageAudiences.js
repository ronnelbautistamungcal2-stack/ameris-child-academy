import { accessibleCenterIds } from "@/lib/auth";
import { EMPLOYED_WHERE } from "@/lib/employment";
import { STAFF_PORTAL_ROLES, userRoles } from "@/lib/roles";
import { accountIdForUser } from "@/lib/subscriberAccounts";
import { buildParentLinkedChildWhere } from "@/lib/child-parent-links";
import { isAccommodationThread } from "@/lib/messageWorkflows";

export const MESSAGE_AUDIENCE_OPTIONS = [
  // Everyone the sender can reach: staff, admins and parents (client sheet
  // 10-29 (13), row 9: "all parents, or all teachers, or all users").
  { key: "ALL_USERS", label: "All Users", description: "Every staff member, admin and parent" },
  {
    key: "ALL_STAFF",
    label: "All Staff",
    description: "Teachers, coaches, and other staff",
  },
  {
    key: "ALL_TEACHERS",
    label: "All Teachers",
    description: "Teachers only",
  },
  {
    key: "ALL_PARENTS",
    label: "All Parents",
    description: "Parents linked to children in scope",
  },
  {
    key: "ALL_ADMINS",
    label: "All Admins",
    description: "Administrative team",
  },
  {
    key: "ALL_COACHES",
    label: "All Coaches",
    description: "Coaching team",
  },
  // One group per staff role (client sheet 2026-11-07: "send to group (role)").
  { key: "ALL_KITCHEN_STAFF", label: "All Kitchen Staff", description: "Kitchen staff", roles: ["KITCHEN_STAFF"] },
  { key: "ALL_HR_STAFF", label: "All HR Staff", description: "HR staff", roles: ["HR_STAFF"] },
  { key: "ALL_STUDENT_SUPPORT", label: "All Student Support", description: "Student support staff", roles: ["STUDENT_SUPPORT"] },
  { key: "ALL_OTHER_STAFF", label: "All Other Staff", description: "Other staff", roles: ["OTHER_STAFF"] },
];

function makeAudienceError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function normalizeAudienceKey(value) {
  return String(value || "").trim().toUpperCase();
}

function buildRoleMembershipWhere(roles, centerIds = []) {
  const normalizedRoles = Array.isArray(roles)
    ? [...new Set(roles.map((role) => String(role || "").trim().toUpperCase()).filter(Boolean))]
    : [];

  if (!normalizedRoles.length) {
    return null;
  }

  const roleMatch = {
    OR: [
      { role: { in: normalizedRoles } },
      { roles: { hasSome: normalizedRoles } },
      { centers: { some: { role: { in: normalizedRoles } } } },
    ],
  };

  if (!centerIds.length) {
    return roleMatch;
  }

  return {
    AND: [
      roleMatch,
      {
        centers: {
          some: {
            centerId: { in: centerIds },
          },
        },
      },
    ],
  };
}

export function canUseMessageAudiences(user) {
  // The role signed in as, not every role held: an admin who is also a
  // parent never got the group list (client sheet 10-29 (13), row 9).
  return Boolean(user) && String(user.role || "").toUpperCase() !== "PARENT";
}

export function getMessageAudienceOption(key) {
  return (
    MESSAGE_AUDIENCE_OPTIONS.find((option) => option.key === normalizeAudienceKey(key)) ||
    null
  );
}

export async function getAllowedMessagingCenterIds(prismaClient, user) {
  if (user.role === "ADMIN") {
    // The admin's own subscriber account (null = no account, every center).
    const ids = await accessibleCenterIds(user.id);
    if (ids) return ids;
    const centers = await prismaClient.center.findMany({ select: { id: true } });
    return centers.map((center) => center.id);
  }

  if (user.role === "PARENT") {
    const children = await prismaClient.child.findMany({
      where: buildParentLinkedChildWhere(user.id),
      select: { centerId: true },
    });
    return [...new Set(children.map((child) => child.centerId).filter(Boolean))];
  }

  const memberships = await prismaClient.centerUser.findMany({
    where: { userId: user.id },
    select: { centerId: true },
  });

  return [...new Set(memberships.map((membership) => membership.centerId).filter(Boolean))];
}

async function resolveUsersForRoles(prismaClient, roles, centerIds, excludeUserId) {
  const where = buildRoleMembershipWhere(roles, centerIds);
  if (!where) return [];

  const users = await prismaClient.user.findMany({
    where: {
      id: { not: excludeUserId },
      ...where,
      // Staff groups leave out people who left (client sheet 10-29 (15)).
      AND: [{ disabled: false }, EMPLOYED_WHERE],
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      roles: true,
      pictureUrl: true,
    },
    orderBy: [{ name: "asc" }, { email: "asc" }],
  });

  const normalizedRoles = Array.isArray(roles)
    ? roles.map((role) => String(role || "").trim().toUpperCase())
    : [];

  return users.map((user) => {
    const heldRoles = userRoles(user);
    const asRole = normalizedRoles.find((role) => heldRoles.includes(role)) || null;
    return { ...user, asRole };
  });
}

async function resolveParents(prismaClient, centerIds, excludeUserId) {
  const centerWhere = centerIds.length
    ? {
        OR: [
          { children: { some: { centerId: { in: centerIds } } } },
          { guardianships: { some: { child: { centerId: { in: centerIds } } } } },
        ],
      }
    : {};

  const users = await prismaClient.user.findMany({
    where: {
      id: { not: excludeUserId },
      OR: [{ role: "PARENT" }, { roles: { has: "PARENT" } }],
      ...centerWhere,
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      roles: true,
      pictureUrl: true,
    },
    orderBy: [{ name: "asc" }, { email: "asc" }],
  });

  return users.map((user) => ({ ...user, asRole: "PARENT" }));
}

export async function resolveMessageAudienceUsers({
  prismaClient,
  user,
  audienceKey,
  centerId,
  threadType,
}) {
  const option = getMessageAudienceOption(audienceKey);
  if (!option) {
    throw makeAudienceError("Invalid audience selection.");
  }

  if (!canUseMessageAudiences(user)) {
    throw makeAudienceError("This account cannot send role-based group messages.", 403);
  }

  const normalizedCenterId = String(centerId || "").trim();
  let scopedCenterIds = [];

  if (normalizedCenterId) {
    if (user.role === "ADMIN") {
      scopedCenterIds = [normalizedCenterId];
    } else {
      const allowedCenterIds = await getAllowedMessagingCenterIds(prismaClient, user);
      if (!allowedCenterIds.includes(normalizedCenterId)) {
        throw makeAudienceError("Forbidden", 403);
      }
      scopedCenterIds = [normalizedCenterId];
    }
  } else {
    // No center picked: every center the sender reaches (an admin's whole
    // subscriber account, never another account's centers).
    scopedCenterIds = await getAllowedMessagingCenterIds(prismaClient, user);
  }

  const accommodationThread = isAccommodationThread(threadType);
  if (
    accommodationThread &&
    !["ALL_STAFF", "ALL_TEACHERS"].includes(option.key)
  ) {
    throw makeAudienceError(
      "Accommodations can only be sent to teachers or staff.",
    );
  }

  switch (option.key) {
    case "ALL_USERS": {
      // Staff in their staff role first, then admins, then parents; one entry each.
      const lists = await Promise.all(
        ["ALL_STAFF", "ALL_ADMINS", "ALL_PARENTS"].map((key) =>
          resolveMessageAudienceUsers({ prismaClient, user, audienceKey: key, centerId, threadType }),
        ),
      );
      const seen = new Set();
      return lists.flat().filter((u) => !seen.has(u.id) && seen.add(u.id));
    }
    case "ALL_STAFF":
      return resolveUsersForRoles(
        prismaClient,
        accommodationThread
          ? ["TEACHER", ...STAFF_PORTAL_ROLES]
          : ["TEACHER", ...STAFF_PORTAL_ROLES, "COACH"],
        scopedCenterIds,
        user.id,
      );
    case "ALL_TEACHERS":
      return resolveUsersForRoles(prismaClient, ["TEACHER"], scopedCenterIds, user.id);
    case "ALL_COACHES":
      return resolveUsersForRoles(prismaClient, ["COACH"], scopedCenterIds, user.id);
    case "ALL_ADMINS": {
      // Admins of the sender's own subscriber account (admins need no center rows).
      const admins = await resolveUsersForRoles(prismaClient, ["ADMIN"], [], user.id);
      const accountId = await accountIdForUser(user.id);
      if (!accountId) return admins;
      const inAccount = new Set(
        (await prismaClient.user.findMany({ where: { id: { in: admins.map((a) => a.id) }, subscriberAccountId: accountId }, select: { id: true } })).map((u) => u.id),
      );
      return admins.filter((a) => inAccount.has(a.id));
    }
    case "ALL_PARENTS":
      return resolveParents(prismaClient, scopedCenterIds, user.id);
    default:
      if (option.roles) return resolveUsersForRoles(prismaClient, option.roles, scopedCenterIds, user.id);
      throw makeAudienceError("Invalid audience selection.");
  }
}
