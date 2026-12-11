import { getSession } from "@/lib/auth";
import { behaviorTypeLabel, characterHighlightLabel } from "@/lib/dailyLogOptions";
import { CURRENT_IPP_STATUSES } from "@/lib/ipp";
import prisma from "@/lib/prisma";
import { goalStatus, levelForStatus, sopPercent } from "@/lib/sop";
import { canViewChildReport } from "@/lib/reportAccess";
import { canUseChild } from "@/lib/sopServer";
import { ACTIVE_TEACHER_LINK } from "@/lib/employment";

// Student Performance Report (client mockups 2026-10-02), the same report
// for parents, teachers, coaches and Student Support.

const LOG_DAYS = 400; // Citizenship, highlights and corrections the cards can filter
const ACTIVITY_LIMIT = 50;

/** A step's Exposure / Competency / Mastery wording: { exposure, competency, mastery } (blank when not set). */
function stepCriteria(value) {
  const c = value && typeof value === "object" ? value : {};
  const text = (v) => (typeof v === "string" ? v.trim() : "");
  return { exposure: text(c.exposure), competency: text(c.competency), mastery: text(c.mastery) };
}

function dayKey(date) {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Status mix (whole percentages) for a list of { step, level } goals. */
function mix(goals, birthDate) {
  const counts = { CRITICAL: 0, AT_RISK: 0, ON_TRACK: 0, AHEAD: 0, EXCELLING: 0 };
  for (const g of goals) counts[goalStatus(g.step, g.level, birthDate)] += 1;
  const total = goals.length || 1;
  return Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, Math.round((v * 100) / total)]));
}

/**
 * GET /api/v1/reports/student/:childId[?logDate=YYYY-MM-DD]
 * Citizenship Grade scores, Active Goals, Milestones (the Milestones % over
 * the goals currently worked on in every category and,
 * per category, the status mix and the active goals with their levels, as on
 * SOP Tracking), Character Highlights and Course
 * Corrections (newest first), open IPPs and the Student Activity Log (latest
 * entries, or one day with logDate).
 */
export default async function handler(req, res) {
  try {
    const session = await getSession(req, res);
    if (!session) return res.status(401).json({ error: "Unauthorized" });
    if (req.method !== "GET") {
      res.setHeader("Allow", ["GET"]);
      return res.status(405).end();
    }
    const child = await prisma.child.findUnique({
      where: { id: String(req.query.childId) },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        birthDate: true,
        photoUrl: true,
        centerId: true,
        classRoomId: true,
        parentId: true,
        enrollmentStartDate: true,
        guardians: { select: { guardianId: true } },
        classRoom: { select: { name: true, teachers: { where: ACTIVE_TEACHER_LINK, select: { teacher: { select: { name: true, email: true } } } } } },
      },
    });
    if (!child || !(await canViewChildReport(session.user, child))) return res.status(404).json({ error: "Child not found" });

    const since = new Date(Date.now() - LOG_DAYS * 86400000);
    let activityWhere = { childId: child.id };
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.logDate || ""))) {
      const [y, m, d] = req.query.logDate.split("-").map(Number);
      activityWhere = { childId: child.id, createdAt: { gte: new Date(y, m - 1, d), lt: new Date(y, m - 1, d + 1) } };
    }

    const [progress, logs, plans, activity] = await Promise.all([
      prisma.progress.findMany({
        where: { childId: child.id, lesson: { isStep: true }, OR: [{ active: true }, { assessedAt: { not: null } }, { status: { not: "NOT_STARTED" } }] },
        select: {
          status: true,
          active: true,
          assessedAt: true,
          lesson: { select: { id: true, title: true, linkedLessonId: true, description: true, criteria: true, subCategory: true, ageYears: true, ageMonths: true, maxAgeYears: true, maxAgeMonths: true, category: { select: { name: true } } } },
        },
      }),
      prisma.activityLog.findMany({
        where: {
          childId: child.id,
          createdAt: { gte: since },
          OR: [{ type: { in: ["BEHAVIOR", "CHARACTER_HIGHLIGHT"] } }, { details: { path: ["kind"], equals: "DAILY_GRADE" } }],
        },
        select: { id: true, type: true, details: true, notes: true, createdAt: true, recordedBy: { select: { name: true, email: true } } },
        orderBy: { createdAt: "desc" },
      }),
      prisma.behaviorPlan.findMany({
        where: { childId: child.id, status: { in: CURRENT_IPP_STATUSES } },
        select: { id: true, title: true, focusArea: true, startDate: true },
        orderBy: { startDate: "desc" },
      }),
      prisma.activityLog.findMany({
        where: activityWhere,
        select: { id: true, type: true, details: true, notes: true, createdAt: true, recordedBy: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
        take: ACTIVITY_LIMIT,
      }),
    ]);

    const goals = progress.map((p) => ({
      step: p.lesson,
      level: levelForStatus(p.status),
      active: p.active,
      category: p.lesson.category?.name || "General",
    }));
    const categories = new Map();
    for (const g of goals) {
      if (!categories.has(g.category)) categories.set(g.category, []);
      categories.get(g.category).push(g);
    }
    const milestones = [...categories.entries()]
      .sort(([a], [b]) => (a === "General" ? -1 : b === "General" ? 1 : a.localeCompare(b)))
      .map(([name, list]) => ({
        name,
        distribution: mix(list, child.birthDate),
        goals: list
          .filter((g) => g.active)
          .map((g) => ({
            id: g.step.id,
            title: g.step.title,
            question: g.step.description || "",
            level: g.level,
            // What Exposure / Competency / Mastery mean for this step, from the
            // Steps of Progression Bank (client sheet 10-29 (9), row 6).
            criteria: stepCriteria(g.step.criteria),
          })),
      }));
    // Parents mark off goals in the General category only; staff who track
    // the child can mark every category (client request 2026-10-23).
    const trackAll = await canUseChild(session.user, child);
    // Parents move the line for any category (client sheet 10-29 (11), row 20).
    const canTrack = trackAll || session.user.role === "PARENT" ? "ALL" : null;

    return res.status(200).json({
      child: {
        id: child.id,
        name: `${child.firstName || ""} ${child.lastName || ""}`.trim(),
        birthDate: child.birthDate,
        photoUrl: child.photoUrl,
        classroom: child.classRoom?.name || "",
        teacher: (child.classRoom?.teachers || []).map((t) => t.teacher.name || t.teacher.email).join(", "),
        startDate: child.enrollmentStartDate,
      },
      citizenship: logs
        .filter((l) => l.details?.kind === "DAILY_GRADE" && Number.isFinite(Number(l.details?.grade ?? l.details?.domainAvg)))
        .map((l) => ({ date: dayKey(l.createdAt), score: Number(l.details.grade ?? l.details.domainAvg) }))
        .reverse(),
      // lessonId: the step's lesson, opened from the goal (client sheet 10-29 (11), row 49).
      activeGoals: goals.filter((g) => g.active).map((g) => ({ id: g.step.id, title: g.step.title, lessonId: g.step.linkedLessonId || null })),
      milestones,
      milestonePct: sopPercent(goals, child.birthDate),
      canTrack,
      characterHighlights: logs
        .filter((l) => l.type === "CHARACTER_HIGHLIGHT")
        .map((l) => ({ id: l.id, label: l.details?.behaviorName || characterHighlightLabel(l.details?.characterHighlightType), date: dayKey(l.createdAt), notes: l.notes || "", loggedBy: l.recordedBy?.name || l.recordedBy?.email || "" })),
      courseCorrections: logs
        .filter((l) => l.type === "BEHAVIOR" && l.details?.kind !== "DAILY_GRADE")
        .map((l) => ({
          id: l.id,
          label: l.details?.behaviorName || behaviorTypeLabel(l.details?.behaviorType),
          level: Number(l.details?.behaviorLevel) || null,
          date: dayKey(l.createdAt),
          notes: l.notes || "",
          loggedBy: l.recordedBy?.name || l.recordedBy?.email || "",
        })),
      ipps: plans.map((p) => ({ id: p.id, title: p.focusArea || p.title, date: dayKey(p.startDate) })),
      activity: activity.map((a) => ({
        id: a.id,
        type: a.type,
        details: a.details,
        notes: a.notes,
        createdAt: a.createdAt,
        recordedBy: a.recordedBy?.name || "",
      })),
    });
  } catch (e) {
    console.error("student report error:", e);
    return res.status(500).json({ error: "Internal server error" });
  }
}
