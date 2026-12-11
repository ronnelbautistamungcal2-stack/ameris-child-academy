import { CenterSelect, NAVY, ReportControls, ReportMessage, ReportSheet, input, longDate, monthRange, shortDate, useReportCenters } from "@/components/reports/ReportSheet";
import { apiJson } from "@/lib/api";
import { exportToExcel } from "@/lib/exportTable";
import { useCallback, useEffect, useState } from "react";

// Budget Spending report (client sheet 10-29 (15), row 13): how much was
// actually spent from the classroom budgets, split by category.

const HEAD = "bg-[#16305e] text-white";
const ZEBRA = "odd:bg-white even:bg-blue-50/60 dark:odd:bg-gray-900 dark:even:bg-gray-800";
const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;

export default function BudgetSpendingReport() {
  const { centers, centerId, setCenterId, centerName } = useReportCenters();
  const [range, setRange] = useState(() => monthRange());
  const [classes, setClasses] = useState([]);
  const [classRoomId, setClassRoomId] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!centerId) return setClasses([]);
    apiJson(`/api/v1/classes?centerId=${encodeURIComponent(centerId)}`)
      .then((rows) => setClasses(Array.isArray(rows) ? rows : []))
      .catch(() => setClasses([]));
  }, [centerId]);

  const load = useCallback(() => {
    if (!centerId) return;
    setError("");
    const qs = new URLSearchParams({ centerId, ...range, ...(classRoomId ? { classRoomId } : {}) });
    apiJson(`/api/v1/reports/budget-spending?${qs}`)
      .then(setData)
      .catch((e) => setError(e.message || "Failed to load the report"));
  }, [centerId, range, classRoomId]);

  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  const categories = data?.byCategory.map((c) => c.category) || [];

  function exportSpending() {
    exportToExcel(`budget-spending-${data.from}-to-${data.to}`, [
      {
        name: "By Category",
        headers: ["Category", "Expenses", "Spent"],
        rows: [...data.byCategory.map((c) => [c.category, c.count, c.total]), ["Total", data.byCategory.reduce((n, c) => n + c.count, 0), data.totals.spent]],
      },
      {
        name: "By Budget",
        headers: ["Classroom", "Period", "Budget", ...categories, "Spent", "Remaining"],
        rows: [
          ...data.budgets.map((b) => [b.classroom, `${shortDate(b.startDate)} – ${shortDate(b.endDate)}`, b.allocated, ...categories.map((c) => b.byCategory[c] || 0), b.spent, b.remaining]),
          ["Total", "", data.totals.allocated, ...categories.map((c) => data.byCategory.find((x) => x.category === c).total), data.totals.spent, data.totals.remaining],
        ],
      },
    ]);
  }

  return (
    <div className="space-y-4">
      <ReportControls
        title="Budget Spending"
        actions={
          data?.budgets.length ? (
            <button type="button" onClick={exportSpending} className="rounded-lg border border-emerald-300 px-4 py-2 text-sm font-bold text-emerald-700 hover:bg-emerald-50">
              Export to Excel
            </button>
          ) : null
        }
      >
        <CenterSelect centers={centers} centerId={centerId} setCenterId={setCenterId} />
        <label className="block text-sm font-bold">
          Classroom
          <select value={classRoomId} onChange={(e) => setClassRoomId(e.target.value)} className={input}>
            <option value="">All classrooms</option>
            <option value="NONE">No classroom</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="block text-sm font-bold">
          From
          <input type="date" value={range.from} onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))} className={input} />
        </label>
        <label className="block text-sm font-bold">
          To
          <input type="date" value={range.to} onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))} className={input} />
        </label>
      </ReportControls>

      {error ? (
        <ReportMessage tone="red">{error}</ReportMessage>
      ) : !centerId ? (
        <ReportMessage>Choose a center to see its budget spending.</ReportMessage>
      ) : !data ? (
        <ReportMessage>Loading...</ReportMessage>
      ) : !data.budgets.length ? (
        <ReportMessage>No budgets in these dates.</ReportMessage>
      ) : (
        <ReportSheet
          heading={centerName}
          title="Budget Spending"
          subtitle={`${longDate(data.from)} – ${longDate(data.to)}`}
          meta={[["Budget", money(data.totals.allocated)], ["Spent", money(data.totals.spent)], ["Remaining", money(data.totals.remaining)]]}
        >
          <div className="space-y-6 px-6 pb-6">
            <section>
              <h2 className={`mb-2 text-lg font-black ${NAVY}`}>Spent by category</h2>
              {data.byCategory.length ? (
                <table className="w-full max-w-xl border-collapse text-sm">
                  <thead>
                    <tr className={HEAD}>
                      <th className="px-3 py-2 text-left text-xs font-bold">Category</th>
                      <th className="px-3 py-2 text-right text-xs font-bold">Expenses</th>
                      <th className="px-3 py-2 text-right text-xs font-bold">Spent</th>
                      <th className="px-3 py-2 text-right text-xs font-bold">Share</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.byCategory.map((c) => (
                      <tr key={c.category} className={ZEBRA}>
                        <td className="px-3 py-1 font-semibold">{c.category}</td>
                        <td className="px-3 py-1 text-right">{c.count}</td>
                        <td className="px-3 py-1 text-right">{money(c.total)}</td>
                        <td className="px-3 py-1 text-right">{data.totals.spent ? Math.round((c.total / data.totals.spent) * 100) : 0}%</td>
                      </tr>
                    ))}
                    <tr className="bg-emerald-50 font-bold dark:bg-gray-800">
                      <td className="px-3 py-1">Total</td>
                      <td className="px-3 py-1 text-right">{data.byCategory.reduce((n, c) => n + c.count, 0)}</td>
                      <td className="px-3 py-1 text-right">{money(data.totals.spent)}</td>
                      <td className="px-3 py-1" />
                    </tr>
                  </tbody>
                </table>
              ) : (
                <p className="text-sm text-gray-600">Nothing was spent in these dates.</p>
              )}
            </section>
            <section>
              <h2 className={`mb-2 text-lg font-black ${NAVY}`}>By budget</h2>
              <table className="w-full min-w-[700px] border-collapse text-sm">
                <thead>
                  <tr className={HEAD}>
                    <th className="px-3 py-2 text-left text-xs font-bold">Classroom</th>
                    <th className="px-3 py-2 text-left text-xs font-bold">Period</th>
                    <th className="px-3 py-2 text-right text-xs font-bold">Budget</th>
                    {categories.map((c) => <th key={c} className="px-3 py-2 text-right text-xs font-bold">{c}</th>)}
                    <th className="px-3 py-2 text-right text-xs font-bold">Spent</th>
                    <th className="px-3 py-2 text-right text-xs font-bold">Remaining</th>
                  </tr>
                </thead>
                <tbody>
                  {data.budgets.map((b) => (
                    <tr key={b.id} className={ZEBRA}>
                      <td className="px-3 py-1 font-semibold">{b.classroom}</td>
                      <td className="px-3 py-1">{shortDate(b.startDate)} – {shortDate(b.endDate)}</td>
                      <td className="px-3 py-1 text-right">{money(b.allocated)}</td>
                      {categories.map((c) => <td key={c} className="px-3 py-1 text-right">{b.byCategory[c] ? money(b.byCategory[c]) : "—"}</td>)}
                      <td className="px-3 py-1 text-right font-semibold">{money(b.spent)}</td>
                      <td className={`px-3 py-1 text-right font-semibold ${b.remaining < 0 ? "text-red-600" : ""}`}>{money(b.remaining)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            <p className="text-xs text-gray-500">Budgets that overlap these dates are listed; only expenses dated within them are counted.</p>
          </div>
        </ReportSheet>
      )}
    </div>
  );
}
