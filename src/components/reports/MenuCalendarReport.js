import { CenterSelect, NAVY, ReportControls, ReportMessage, ReportSheet, input, useReportCenters } from "@/components/reports/ReportSheet";
import { apiJson } from "@/lib/api";
import { useEffect, useMemo, useState } from "react";

// Menu Calendar (client sheet 10-29 (14), row 14): the planned menu for one
// age group and month, laid out as a calendar to print and post. With
// served=true it is the Actual Meals Served calendar (client sheet 10-29 (15),
// row 22): what the kitchen recorded as served, with a meal filter too.

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const pad = (n) => String(n).padStart(2, "0");

function thisMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

/** Weeks of the month as rows of date keys (null outside the month), Sunday first. */
function monthWeeks(month) {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(y, m - 1, 1).getDay();
  const last = new Date(y, m, 0).getDate();
  const cells = [...Array(first).fill(null), ...Array.from({ length: last }, (_, i) => `${month}-${pad(i + 1)}`)];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

export default function MenuCalendarReport({ served = false }) {
  const { centers, centerId, setCenterId, centerName } = useReportCenters();
  const [month, setMonth] = useState(thisMonth);
  const [ageGroup, setAgeGroup] = useState("");
  const [meal, setMeal] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!centerId || !month) return;
    setError("");
    setData(null);
    const qs = new URLSearchParams({ centerId, month, ...(ageGroup ? { ageGroup } : {}), ...(meal ? { meal } : {}), ...(served ? { kind: "SERVED" } : {}) });
    apiJson(`/api/v1/reports/menu-calendar?${qs}`)
      .then((d) => {
        setData(d);
        if (d.ageGroup !== ageGroup) setAgeGroup(d.ageGroup);
      })
      .catch((e) => setError(e.message || "Failed to load the menu"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [centerId, month, ageGroup, meal, served]);

  const weeks = useMemo(() => (data ? monthWeeks(data.month) : []), [data]);
  // Weekends show only when something is planned on one.
  const columns = useMemo(() => {
    if (!data) return [];
    const weekend = Object.keys(data.days).some((key) => [0, 6].includes(new Date(`${key}T00:00:00`).getDay()));
    return weekend ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5];
  }, [data]);
  const visibleWeeks = weeks.filter((week) => columns.some((c) => week[c]));
  const monthLabel = data ? new Date(`${data.month}-01T00:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" }) : "";
  const groupLabel = data?.ageGroups.find((g) => g.key === data.ageGroup)?.label || "";
  const empty = data && !Object.keys(data.days).length;

  return (
    <div className="space-y-4">
      <ReportControls title={served ? "Actual Meals Served" : "Menu Calendar"}>
        <CenterSelect centers={centers} centerId={centerId} setCenterId={setCenterId} />
        <label className="block text-sm font-bold">
          Month
          <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className={input} />
        </label>
        <label className="block text-sm font-bold">
          Age Group
          <select value={data?.ageGroup || ageGroup} onChange={(e) => setAgeGroup(e.target.value)} className={input} disabled={!data}>
            {(data?.ageGroups || []).map((g) => (
              <option key={g.key} value={g.key}>
                {g.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-bold">
          Meal
          <select value={meal} onChange={(e) => setMeal(e.target.value)} className={input} disabled={!data}>
            <option value="">All meals</option>
            {(data?.allMeals || []).map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      </ReportControls>
      {error ? <ReportMessage tone="red">{error}</ReportMessage> : null}
      {!centerId ? (
        <ReportMessage>Choose a center to generate the report.</ReportMessage>
      ) : !data ? (
        <ReportMessage>Loading…</ReportMessage>
      ) : (
        <ReportSheet heading={centerName} title={served ? `${monthLabel} Meals Served` : `${monthLabel} Menu`} subtitle={[groupLabel, meal ? data.meals[0]?.label : ""].filter(Boolean).join(" · ")}>
          {empty ? (
            <p className="px-6 pb-4 text-sm text-gray-600 dark:text-gray-400">
              {served
                ? `Nothing is recorded as served for ${groupLabel} in ${monthLabel}. The kitchen records it on Menus as Actually Served.`
                : `Nothing is planned for ${groupLabel} in ${monthLabel}. Menus are set up under Program Setup > Menus.`}
            </p>
          ) : null}
          <table className="w-full min-w-[640px] table-fixed border-collapse text-xs">
            <thead>
              <tr className="bg-[#16305e] text-white">
                {columns.map((c) => (
                  <th key={c} className="border border-gray-400 px-2 py-1.5 text-center font-bold">
                    {WEEKDAYS[c]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleWeeks.map((week, i) => (
                <tr key={i} className="break-inside-avoid">
                  {columns.map((c) => {
                    const key = week[c];
                    const byMeal = (key && data.days[key]) || {};
                    return (
                      <td key={c} className={`h-28 border border-gray-400 p-1.5 align-top ${key ? "" : "bg-gray-50 dark:bg-gray-800"}`}>
                        {key ? (
                          <>
                            <div className={`mb-1 text-right text-sm font-black ${NAVY}`}>{Number(key.slice(8))}</div>
                            {data.meals
                              .filter((m) => byMeal[m.key]?.length)
                              .map((m) => (
                                <div key={m.key} className="mb-1">
                                  <div className="font-bold text-[#2f6fb3]">{m.label}</div>
                                  <div className="leading-snug">{byMeal[m.key].map((line) => line.item).join(", ")}</div>
                                </div>
                              ))}
                          </>
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="px-6 py-2 text-xs text-gray-500 print:hidden">
            {served ? "Shows what the kitchen recorded as actually served." : "Shows the planned menu, the one parents see."} Choose an age group, meal and month, then print.
          </p>
        </ReportSheet>
      )}
    </div>
  );
}
