// Kitchen and meal reports on the server: Infant Feeding Report, Meal
// Production Record and Meal Claim (client request 2026-10-23).

import {
  MEAL_LETTERS,
  ageInMonths,
  childrenGroupFor,
  claimAge,
  dateKeysBetween,
  infantGroupFor,
  localDateKey,
  mealKeyForLog,
  mealLabel,
} from "@/lib/foodReports";
import { isCenterOpenOn, providedMealKeys } from "@/lib/centerSettings";
import { dbDate } from "@/lib/menuAccess";
import { COMPONENTS, MEALS, ageGroupsFor, componentsFor } from "@/lib/menuPlan";
import prisma from "@/lib/prisma";
import { enrolledWhere } from "@/lib/reportAccess";

const childName = (c) => `${c.firstName || ""} ${c.lastName || ""}`.trim();

/** Activity logs are bucketed by the server's local day. */
function localRange(from, to) {
  const start = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  end.setDate(end.getDate() + 1);
  return { gte: start, lt: end };
}

function formulaOf(child) {
  const plan = child.feedingPlan && typeof child.feedingPlan === "object" ? child.feedingPlan : {};
  return String(plan.formula || plan.milk || plan.milkType || "").trim();
}

/** Every child the center has had (the report can be pulled from history). */
export async function feedingReportChildren(centerId) {
  const children = await prisma.child.findMany({
    where: { centerId },
    select: { id: true, firstName: true, lastName: true, birthDate: true, enrollmentEndDate: true },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
  });
  return children.map((c) => ({ id: c.id, name: childName(c), birthDate: c.birthDate, enrolled: !c.enrollmentEndDate || c.enrollmentEndDate >= new Date() }));
}

/**
 * Individual Infant Feeding Report, from what the kitchen recorded on Infant
 * Portions only (client sheet 15, row 7): one line per meal or snack with the
 * bottle (the breast milk / formula portion) and the other components served.
 * Nothing comes from the teacher's Log Activity, so there is no separate
 * bottle line and no "consumed" amount. Milk/formula comes from the child's
 * feeding plan.
 */
export async function infantFeedingReport({ centerId, childId, from, to }) {
  const child = await prisma.child.findFirst({
    where: { id: childId, centerId },
    select: { id: true, firstName: true, lastName: true, birthDate: true, feedingPlan: true, classRoom: { select: { name: true } } },
  });
  if (!child) return null;
  const portions = await prisma.infantPortion.findMany({ where: { childId, date: { gte: dbDate(from), lte: dbDate(to) } } });
  const menu = portions.length
    ? await prisma.menuItem.findMany({
        where: { centerId, kind: { in: ["SERVED", "PLANNED"] }, date: { gte: dbDate(from), lte: dbDate(to) } },
      })
    : [];
  const itemFor = (date, meal, ageGroup, component) => {
    const rows = menu.filter((m) => m.date.toISOString().slice(0, 10) === date && m.meal === meal && m.ageGroup === ageGroup && m.component === component);
    return (rows.find((m) => m.kind === "SERVED") || rows.find((m) => m.kind === "PLANNED"))?.item || "";
  };
  const formula = formulaOf(child);
  const mealOrder = MEALS.map((m) => m.key);

  const days = {};
  for (const p of portions) {
    const date = p.date.toISOString().slice(0, 10);
    const day = (days[date] ||= { date, rows: {} });
    const row = (day.rows[p.meal] ||= { meal: p.meal, activity: mealLabel(p.meal), milk: "", offered: "", components: [] });
    if (p.component === "breastMilkOrFormula") {
      // The client's sheet says "Formula" here; the brand is in the header.
      row.milk = "Formula";
      row.offered = p.amount;
    } else {
      const order = componentsFor(p.meal, p.ageGroup).indexOf(p.component);
      row.components.push({ order, text: `${itemFor(date, p.meal, p.ageGroup, p.component) || COMPONENTS[p.component]} — ${p.amount}` });
    }
  }
  const list = Object.values(days)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({
      date: d.date,
      rows: Object.values(d.rows)
        .sort((a, b) => mealOrder.indexOf(a.meal) - mealOrder.indexOf(b.meal))
        .map(({ meal, components, ...r }) => ({ ...r, components: components.sort((a, b) => a.order - b.order).map((c) => c.text) })),
    }));
  return {
    child: {
      id: child.id,
      name: childName(child),
      birthDate: child.birthDate,
      ageGroup: (() => {
        const months = ageInMonths(child.birthDate, from);
        return months == null ? "" : months < 6 ? "Younger Infants" : months < 12 ? "Older Infants" : `${Math.floor(months / 12)}+ years`;
      })(),
      classroom: child.classRoom?.name || "",
      formula,
    },
    days: list,
    componentColumns: Math.max(2, ...list.flatMap((d) => d.rows.map((r) => r.components.length))),
  };
}

/** Distinct children with a meal log, per day and meal. */
async function mealLogsByDay(centerId, from, to) {
  const logs = await prisma.activityLog.findMany({
    where: { type: { in: ["MEAL", "SNACK"] }, createdAt: localRange(from, to), child: { centerId } },
    select: { childId: true, details: true, createdAt: true },
  });
  const served = {}; // date -> meal -> Set(childId)
  for (const log of logs) {
    const meal = mealKeyForLog(log.details);
    if (!meal) continue;
    const date = localDateKey(log.createdAt);
    ((served[date] ||= {})[meal] ||= new Set()).add(log.childId);
  }
  return served;
}

/**
 * The age group a child counts in on a day: an infant group under 12 months,
 * else the center's children group for their age, else the nearest one (a
 * child older than every set range counts in the oldest). Children with no
 * birth date count in the first children group.
 */
function servingGroupFor(groups, months) {
  const children = groups.filter((g) => !g.key.endsWith("Infants"));
  if (months == null) return children[0]?.key || null;
  if (months < 12) {
    const infant = infantGroupFor(months);
    if (groups.some((g) => g.key === infant)) return infant;
  }
  const exact = childrenGroupFor(children, months);
  if (exact) return exact;
  let best = null;
  let bestGap = Infinity;
  for (const g of children) {
    const m = /^children-(\d+)-(\d+)$/.exec(g.key);
    if (!m) return g.key;
    const gap = months < Number(m[1]) ? Number(m[1]) - months : months - Number(m[2]);
    if (gap < bestGap) {
      best = g.key;
      bestGap = gap;
    }
  }
  return best;
}

/**
 * Meal Production Record for one meal, one sheet per age group (client sheet
 * 15, rows 5-6): the components actually served to that group (kitchen menu),
 * the planned number served (typed in) and the actual number served — the
 * children in that group whose meal is on the Meal Claim that day. Every
 * child on the claim is counted in exactly one group, so the groups add up to
 * the claim's total. Infant groups are listed only when they have something.
 */
export async function mealProductionReport({ centerId, meal, from, to }) {
  const center = await prisma.center.findUnique({ where: { id: centerId }, select: { id: true, name: true, mealAgeGroups: true, careSchedule: true } });
  const allGroups = ageGroupsFor(center);
  const [menu, planned, served] = await Promise.all([
    prisma.menuItem.findMany({ where: { centerId, meal, kind: "SERVED", date: { gte: dbDate(from), lte: dbDate(to) } } }),
    prisma.mealProductionCount.findMany({ where: { centerId, meal, date: { gte: dbDate(from), lte: dbDate(to) } } }),
    mealLogsByDay(centerId, from, to),
  ]);
  const childIds = [...new Set(Object.values(served).flatMap((byMeal) => [...(byMeal[meal] || [])]))];
  const births = Object.fromEntries(
    (await prisma.child.findMany({ where: { id: { in: childIds } }, select: { id: true, birthDate: true } })).map((c) => [c.id, c.birthDate]),
  );
  // Only the days the center is open (Care & Schedule), client request 2026-10-29.
  const dates = dateKeysBetween(from, to).filter((date) => isCenterOpenOn(center, date));
  const actual = {}; // date -> group -> count
  for (const date of dates) {
    actual[date] = Object.fromEntries(allGroups.map((g) => [g.key, 0]));
    for (const id of served[date]?.[meal] || []) {
      const key = servingGroupFor(allGroups, ageInMonths(births[id], date));
      if (key) actual[date][key] += 1;
    }
  }
  const dayOf = (d) => d.toISOString().slice(0, 10);
  const sheets = allGroups
    .map((g) => {
      const rows = dates.map((date) => {
        const components = [];
        for (const component of componentsFor(meal, g.key)) {
          const item = menu.find((m) => dayOf(m.date) === date && m.ageGroup === g.key && m.component === component)?.item;
          if (item && !components.includes(item)) components.push(item);
        }
        return {
          date,
          components,
          planned: planned.find((p) => dayOf(p.date) === date && p.ageGroup === g.key)?.planned ?? null,
          actual: actual[date][g.key],
        };
      });
      return {
        group: { key: g.key, label: g.label.replace(" Years", ""), infant: g.key.endsWith("Infants") },
        componentColumns: Math.max(3, ...rows.map((r) => r.components.length)),
        rows,
      };
    })
    .filter((s) => !s.group.infant || s.rows.some((r) => r.components.length || r.planned != null || r.actual));
  return {
    center: { id: center.id, name: center.name },
    meal: { key: meal, label: mealLabel(meal) },
    groups: sheets.map((s) => s.group),
    sheets,
  };
}

/**
 * Meal Claim: a 1 for every child, day and meal a teacher logged, with totals,
 * and the monthly summary.
 */
export async function mealClaimReport({ centerId, from, to, enrolledOnly = false }) {
  // Only the days the center is open and the meals it offers, per Center
  // Setup (R13, client 2026-11-10). A center that never ticked its meals
  // keeps every meal.
  const center = await prisma.center.findUnique({ where: { id: centerId }, select: { careSchedule: true, meals: true } });
  const dates = dateKeysBetween(from, to).filter((date) => isCenterOpenOn(center, date));
  const offered = providedMealKeys(center);
  const served = await mealLogsByDay(centerId, from, to);
  const loggedIds = new Set(Object.values(served).flatMap((byMeal) => Object.values(byMeal).flatMap((set) => [...set])));
  const children = await prisma.child.findMany({
    where: {
      centerId,
      // "Currently enrolled" leaves out children whose enrollment has ended.
      ...(enrolledOnly ? { AND: [enrolledWhere()] } : {}),
      OR: [
        { id: { in: [...loggedIds] } },
        {
          AND: [
            { OR: [{ enrollmentStartDate: null }, { enrollmentStartDate: { lte: new Date(`${to}T23:59:59`) } }] },
            { OR: [{ enrollmentEndDate: null }, { enrollmentEndDate: { gte: new Date(`${from}T00:00:00`) } }] },
          ],
        },
      ],
    },
    select: { id: true, firstName: true, lastName: true, birthDate: true, classRoom: { select: { name: true } } },
    orderBy: [{ birthDate: "desc" }, { firstName: "asc" }],
  });
  // Totals count only the children on the sheet.
  if (enrolledOnly) {
    const listed = new Set(children.map((c) => c.id));
    for (const byMeal of Object.values(served)) {
      for (const [meal, ids] of Object.entries(byMeal)) byMeal[meal] = new Set([...ids].filter((id) => listed.has(id)));
    }
  }
  const meals = MEALS.map((m) => m.key).filter((m) => !offered.length || offered.includes(m));
  const rows = children.map((c) => {
    const cells = {};
    const totals = Object.fromEntries(meals.map((m) => [m, 0]));
    for (const date of dates) {
      for (const meal of meals) {
        if (served[date]?.[meal]?.has(c.id)) {
          cells[`${date}|${meal}`] = 1;
          totals[meal] += 1;
        }
      }
    }
    return {
      id: c.id,
      firstName: c.firstName,
      lastName: c.lastName || "",
      birthDate: c.birthDate,
      age: claimAge(c.birthDate, to),
      classroom: c.classRoom?.name || "",
      cells,
      totals,
    };
  });
  const dayTotals = {};
  for (const date of dates) for (const meal of meals) dayTotals[`${date}|${meal}`] = served[date]?.[meal]?.size || 0;
  const anyMealDays = dates.filter((d) => meals.some((m) => dayTotals[`${d}|${m}`] > 0));
  const summary = meals.map((meal) => {
    const total = dates.reduce((s, d) => s + dayTotals[`${d}|${meal}`], 0);
    const daysServed = dates.filter((d) => dayTotals[`${d}|${meal}`] > 0).length;
    return { meal, label: mealLabel(meal), total, days: daysServed, average: daysServed ? Math.round((total / daysServed) * 10) / 10 : 0 };
  });
  return {
    dates,
    meals: meals.map((m) => ({ key: m, letter: MEAL_LETTERS[m], label: mealLabel(m) })),
    rows,
    dayTotals,
    anyMealDays,
    summary: {
      childrenOnRoster: children.length,
      daysAnyMealServed: anyMealDays.length,
      meals: summary,
      total: summary.reduce((s, m) => s + m.total, 0),
    },
  };
}
