import { getSession } from "@/lib/auth";
import { dbDate } from "@/lib/menuAccess";
import { COMPONENTS, MEALS, ageGroupsFor, componentsFor, mealKeysFor } from "@/lib/menuPlan";
import prisma from "@/lib/prisma";
import { reportCenter } from "@/lib/reportAccess";

const pad = (n) => String(n).padStart(2, "0");

/**
 * GET /api/v1/reports/menu-calendar?centerId=&month=YYYY-MM&ageGroup=[&kind=SERVED][&meal=]
 * The planned menu (what parents see) for one age group and month, by day and
 * meal, for a printable calendar (client sheet 10-29 (14), row 14). kind=SERVED
 * gives the actual meals served instead, and meal= keeps one meal (client
 * sheet 10-29 (15), row 22). Admins, and coaches at their centers, like the
 * other meal reports.
 */
export default async function handler(req, res) {
  try {
    const session = await getSession(req, res);
    if (!session) return res.status(401).json({ error: "Unauthorized" });
    if (req.method !== "GET") {
      res.setHeader("Allow", ["GET"]);
      return res.status(405).end();
    }
    const access = await reportCenter(session.user, req.query.centerId, ["ADMIN", "COACH"]);
    if (access.error) return res.status(access.status).json({ error: access.error });

    const month = String(req.query.month || "");
    const match = /^(\d{4})-(\d{2})$/.exec(month);
    if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) return res.status(400).json({ error: "Choose a month" });
    const year = Number(match[1]);
    const monthIndex = Number(match[2]) - 1;
    const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
    const from = `${month}-01`;
    const to = `${month}-${pad(lastDay)}`;

    const center = await prisma.center.findUnique({ where: { id: access.center.id }, select: { id: true, name: true, meals: true, mealAgeGroups: true } });
    const ageGroups = ageGroupsFor(center).map(({ key, label, range }) => ({ key, label: range ? `${label} (${range})` : label }));
    const ageGroup = ageGroups.find((g) => g.key === req.query.ageGroup)?.key || ageGroups.find((g) => g.key.startsWith("children"))?.key || ageGroups[0]?.key;
    const mealKeys = mealKeysFor(center);
    const allMeals = MEALS.filter((m) => mealKeys.includes(m.key)).map(({ key, label }) => ({ key, label }));
    const meal = allMeals.some((m) => m.key === req.query.meal) ? req.query.meal : "";
    const meals = meal ? allMeals.filter((m) => m.key === meal) : allMeals;
    const kind = req.query.kind === "SERVED" ? "SERVED" : "PLANNED";

    const rows = await prisma.menuItem.findMany({
      where: { centerId: center.id, kind, ageGroup, meal: { in: meals.map((m) => m.key) }, date: { gte: dbDate(from), lte: dbDate(to) } },
      select: { date: true, meal: true, component: true, item: true },
    });

    // days[date][meal] = [{ component, item }] in the meal pattern's order.
    const days = {};
    for (const row of rows) {
      const item = String(row.item || "").trim();
      if (!item) continue;
      const date = row.date.toISOString().slice(0, 10);
      ((days[date] ||= {})[row.meal] ||= []).push({ component: row.component, label: COMPONENTS[row.component] || row.component, item });
    }
    for (const byMeal of Object.values(days)) {
      for (const [meal, list] of Object.entries(byMeal)) {
        const order = componentsFor(meal, ageGroup);
        list.sort((a, b) => order.indexOf(a.component) - order.indexOf(b.component));
      }
    }

    return res.status(200).json({ month, from, to, center: { id: center.id, name: center.name }, kind, ageGroups, ageGroup, allMeals, meal, meals, days });
  } catch (e) {
    console.error("menu calendar report error:", e);
    return res.status(500).json({ error: "Internal server error" });
  }
}
