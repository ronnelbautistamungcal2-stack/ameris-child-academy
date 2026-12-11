import { getSession } from "@/lib/auth";
import { budgetAccess, dateKey, dbDate } from "@/lib/classroomBudgets";
import prisma from "@/lib/prisma";

const isDateKey = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));

/**
 * GET /api/v1/reports/budget-spending?centerId=&from=&to=[&classRoomId=]
 * Budget Spending (client sheet 10-29 (15), row 13): how much was actually
 * spent from the budgets that overlap from..to, by category and by budget.
 * Only expenses dated from..to count. classRoomId "NONE" = the center-wide
 * budgets. Admins and the center's coaches.
 */
export default async function handler(req, res) {
  const session = await getSession(req, res);
  if (!session) return res.status(401).json({ error: "Unauthorized" });
  if (req.method !== "GET") {
    res.setHeader("Allow", ["GET"]);
    return res.status(405).end();
  }
  const centerId = String(req.query.centerId || "");
  const access = await budgetAccess(session.user, centerId);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  const { from, to } = req.query;
  if (!isDateKey(from) || !isDateKey(to) || from > to) return res.status(400).json({ error: "Choose a valid date range" });

  const roomFilter = req.query.classRoomId ? { classRoomId: req.query.classRoomId === "NONE" ? null : String(req.query.classRoomId) } : {};
  const budgets = await prisma.classroomBudget.findMany({
    where: { centerId, ...roomFilter, startDate: { lte: dbDate(to) }, endDate: { gte: dbDate(from) } },
    include: {
      classRoom: { select: { id: true, name: true } },
      // Expense dates are saved as the day at UTC midnight.
      expenses: { where: { date: { gte: dbDate(from), lt: new Date(dbDate(to).getTime() + 24 * 60 * 60 * 1000) } }, select: { amount: true, category: true } },
    },
    orderBy: [{ startDate: "asc" }],
  });

  const categories = new Map();
  const rows = budgets.map((b) => {
    const byCategory = {};
    for (const e of b.expenses) {
      byCategory[e.category] = (byCategory[e.category] || 0) + e.amount;
      const c = categories.get(e.category) || { category: e.category, total: 0, count: 0 };
      c.total += e.amount;
      c.count += 1;
      categories.set(e.category, c);
    }
    const spent = b.expenses.reduce((s, e) => s + e.amount, 0);
    return {
      id: b.id,
      classroom: b.classRoom?.name || "No classroom",
      period: b.period,
      startDate: dateKey(b.startDate),
      endDate: dateKey(b.endDate),
      allocated: b.allocatedAmount,
      spent,
      remaining: b.allocatedAmount - spent,
      byCategory,
    };
  });
  rows.sort((a, b) => a.classroom.localeCompare(b.classroom) || a.startDate.localeCompare(b.startDate));
  const byCategory = [...categories.values()].sort((a, b) => b.total - a.total || a.category.localeCompare(b.category));
  const allocated = rows.reduce((s, r) => s + r.allocated, 0);
  const spent = rows.reduce((s, r) => s + r.spent, 0);
  return res.status(200).json({ from, to, budgets: rows, byCategory, totals: { allocated, spent, remaining: allocated - spent } });
}
