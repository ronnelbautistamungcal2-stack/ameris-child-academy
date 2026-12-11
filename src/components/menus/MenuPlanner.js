import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/router";
import InfantPortionsPanel from "@/components/menus/InfantPortionsPanel";
import useChecklistLinkVisit from "@/hooks/useChecklistLinkVisit";
import {
  AGE_GROUPS,
  COMPONENTS,
  MAX_ITEM_LENGTH,
  MEALS,
  addDays,
  componentsFor,
  formatWeekRange,
  getMeal,
  formatMonth,
  lineKey,
  monthOfWeek,
  parseDateKey,
  toMonthKey,
  requirementsFor,
  toDateKey,
  weekDays,
  weekStartOf,
} from "@/lib/menuPlan";

const NAVY = "text-[#0b2a5b] dark:text-blue-200";

const TONES = {
  purple: {
    row: "bg-purple-50/70 dark:bg-purple-900/10",
    label: "text-purple-700 dark:text-purple-300",
    head: "bg-purple-100/70 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300",
    card: "border-purple-100 dark:border-purple-900/40",
  },
  blue: {
    row: "bg-sky-50/70 dark:bg-sky-900/10",
    label: "text-blue-700 dark:text-blue-300",
    head: "bg-blue-100/60 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300",
    card: "border-blue-100 dark:border-blue-900/40",
  },
  green: {
    row: "bg-green-50/70 dark:bg-green-900/10",
    label: "text-green-700 dark:text-green-300",
    head: "bg-green-100/70 text-green-700 dark:bg-green-900/30 dark:text-green-300",
    card: "border-green-100 dark:border-green-900/40",
  },
};

const TAB_ACTIVE = {
  breakfast: "bg-amber-50 border-b-amber-400 dark:bg-amber-900/20",
  amSnack: "bg-green-50 border-b-green-500 dark:bg-green-900/20",
  lunch: "bg-blue-50 border-b-blue-600 dark:bg-blue-900/20",
  pmSnack: "bg-purple-50 border-b-purple-500 dark:bg-purple-900/20",
  dinner: "bg-orange-50 border-b-orange-500 dark:bg-orange-900/20",
  eveningSnack: "bg-cyan-50 border-b-cyan-600 dark:bg-cyan-900/20",
};

/**
 * Weekly Menu Planner for one center: meal tabs across the top (the meals the
 * center provides), Monday–Friday columns and one row per age group.
 *
 * mode "admin"   – the planned menu lines are inputs, with copy buttons.
 * mode "kitchen" – the planned menu is read-only and each card gets an
 *                  "Actually Served" block the kitchen fills in.
 * mode "view"    – the planned menu, read-only (parents).
 */
export default function MenuPlanner({ editable = false, mode: modeProp, title = "Menu Planner", subtitle }) {
  // Opened from a checklist item that links here: that item can now be checked off.
  useChecklistLinkVisit();
  const mode = modeProp || (editable ? "admin" : "view");
  const editKind = mode === "admin" ? "PLANNED" : mode === "kitchen" ? "SERVED" : null;
  const canEdit = Boolean(editKind);
  const router = useRouter();
  const [weekStart, setWeekStart] = useState(() => weekStartOf(new Date()));
  const [mealKey, setMealKey] = useState("breakfast");
  const [centerId, setCenterId] = useState("");
  const [centers, setCenters] = useState([]);
  const [mealKeys, setMealKeys] = useState(() => MEALS.map((m) => m.key));
  const [ageGroups, setAgeGroups] = useState(AGE_GROUPS);
  const [saved, setSaved] = useState({});
  const [edits, setEdits] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [copying, setCopying] = useState(false);
  const [notice, setNotice] = useState("");
  const [componentLabels, setComponentLabels] = useState({});
  const [labelDraft, setLabelDraft] = useState(null);
  const labelOf = (component) => componentLabels[component] || COMPONENTS[component];

  const days = useMemo(() => weekDays(weekStart), [weekStart]);
  const dayKeys = useMemo(() => days.map(toDateKey), [days]);
  const meals = useMemo(() => MEALS.filter((m) => mealKeys.includes(m.key)), [mealKeys]);
  const meal = getMeal(mealKey);

  const loadWeek = useCallback(async (monday, center) => {
    const start = toDateKey(monday);
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ start, days: "5" });
      if (center) query.set("centerId", center);
      const res = await fetch(`/api/v1/menus?${query}`);
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Request failed");
      const data = await res.json();
      setCenters(data.centers || []);
      if (data.center && data.center.id !== center) setCenterId(data.center.id);
      setMealKeys(data.meals || []);
      setAgeGroups(data.ageGroups?.length ? data.ageGroups : AGE_GROUPS);
      setComponentLabels(data.componentLabels || {});
      const weekKeys = new Set(weekDays(monday).map(toDateKey));
      setSaved((prev) => {
        const next = {};
        for (const [key, value] of Object.entries(prev)) {
          if (!weekKeys.has(key.slice(0, 10))) next[key] = value;
        }
        for (const i of data.items || []) {
          next[lineKey(i.date, i.meal, i.ageGroup, i.component, i.kind)] = i.item;
        }
        return next;
      });
    } catch (e) {
      setError(e.message || "Could not load the menu.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadWeek(weekStart, centerId);
  }, [loadWeek, weekStart, centerId]);

  // Kitchen only: how many infants have portions recorded per day and row.
  const [portionSummary, setPortionSummary] = useState({});
  const [portionPanel, setPortionPanel] = useState(null); // { date, ageGroup }
  const loadPortions = useCallback(async () => {
    if (mode !== "kitchen" || !centerId) return;
    try {
      const query = new URLSearchParams({ centerId, start: toDateKey(weekStart), days: "5", meal: mealKey });
      const res = await fetch(`/api/v1/menus/infant-portions?${query}`);
      if (res.ok) setPortionSummary((await res.json()).summary || {});
    } catch {
      // the badges just stay empty
    }
  }, [mode, centerId, weekStart, mealKey]);
  useEffect(() => {
    loadPortions();
  }, [loadPortions]);

  // Stay on a meal the center provides.
  useEffect(() => {
    if (mealKeys.length && !mealKeys.includes(mealKey)) setMealKey(mealKeys[0]);
  }, [mealKey, mealKeys]);

  // Edits made on other tabs or weeks are kept until saved.
  const changedLines = useMemo(
    () =>
      Object.entries(edits)
        .filter(([key, value]) => value.trim() !== (saved[key] || ""))
        .map(([key, value]) => {
          const [date, lineMeal, ageGroup, component, kind] = key.split("|");
          return { date, meal: lineMeal, ageGroup, component, kind, item: value.trim() };
        }),
    [edits, saved],
  );
  const dirty = changedLines.length > 0;

  const dirtyRef = useRef(false);
  dirtyRef.current = canEdit && dirty;

  useEffect(() => {
    if (!canEdit) return undefined;
    const beforeUnload = (e) => {
      if (!dirtyRef.current) return;
      e.preventDefault();
      e.returnValue = "";
    };
    const routeChange = () => {
      if (dirtyRef.current && !window.confirm("You have unsaved menu changes. Leave without saving?")) {
        router.events.emit("routeChangeError");
        throw "Route change aborted: unsaved menu changes";
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    router.events.on("routeChangeStart", routeChange);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      router.events.off("routeChangeStart", routeChange);
    };
  }, [canEdit, router.events]);

  const valueFor = (key) => (key in edits ? edits[key] : saved[key] || "");

  const setValue = (key, value) => {
    setNotice("");
    setEdits((prev) => ({ ...prev, [key]: value }));
  };

  async function save() {
    if (!dirty) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/v1/menus", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          centerId,
          kind: editKind,
          items: changedLines.map(({ kind, ...line }) => line),
        }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Save failed");
      setSaved((prev) => {
        const next = { ...prev };
        for (const line of changedLines) {
          const key = lineKey(line.date, line.meal, line.ageGroup, line.component, line.kind);
          if (line.item) next[key] = line.item;
          else delete next[key];
        }
        return next;
      });
      setEdits({});
      setNotice("Menu saved.");
    } catch (e) {
      setError(e.message || "Could not save the menu.");
    } finally {
      setSaving(false);
    }
  }

  async function copyFrom(from) {
    const month = monthOfWeek(weekStart);
    const previous = toMonthKey(new Date(Number(month.slice(0, 4)), Number(month.slice(5)) - 2, 1));
    if (
      from === "month" &&
      !window.confirm(
        `Copy the ${formatMonth(previous)} menu into ${formatMonth(month)}? Lines already filled in ${formatMonth(month)} are kept.`,
      )
    ) {
      return;
    }
    setCopying(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/v1/menus/copy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(from === "month" ? { centerId, from, month } : { centerId, from, start: toDateKey(weekStart) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Copy failed");
      const range = from === "month" ? formatMonth(previous) : `${shortDate(data.sourceStart)} – ${shortDate(data.sourceEnd)}`;
      const into = from === "month" ? formatMonth(month) : "this week";
      setNotice(
        data.found === 0
          ? `There is no menu for ${range} to copy.`
          : data.copied === 0
            ? `Every line from ${range} is already filled in ${into}.`
            : `Copied ${data.copied} line${data.copied === 1 ? "" : "s"} from ${range} into ${into}. Lines already filled in were kept.`,
      );
      await loadWeek(weekStart, centerId);
    } catch (e) {
      setError(e.message || "Could not copy the menu.");
    } finally {
      setCopying(false);
    }
  }

  // Kitchen: one Copy per age group fills Actually Served from the plan (client request 2026-10-29).
  function copyPlannedToServed(date, groupKey) {
    for (const component of componentsFor(mealKey, groupKey)) {
      const planned = saved[lineKey(date, mealKey, groupKey, component, "PLANNED")] || "";
      if (planned) setValue(lineKey(date, mealKey, groupKey, component, "SERVED"), planned);
    }
  }

  // Copy a day's menu from another age group; matching components only. Admins
  // copy the plan; the kitchen copies what was actually served (client sheet
  // 10-29 (15), row 14).
  function copyFromAgeGroup(date, toGroup, fromGroup, kind = "PLANNED") {
    if (!fromGroup) return;
    const targets = new Set(componentsFor(mealKey, toGroup));
    for (const component of componentsFor(mealKey, fromGroup)) {
      if (!targets.has(component)) continue;
      const source = valueFor(lineKey(date, mealKey, fromGroup, component, kind));
      if (source) setValue(lineKey(date, mealKey, toGroup, component, kind), source);
    }
  }

  // Admin: empty every planned line of this week only, all meals and age groups.
  async function clearWeek() {
    const keys = Object.keys(saved).filter((key) => dayKeys.includes(key.slice(0, 10)) && key.endsWith("|PLANNED"));
    if (!keys.length) {
      setNotice("This week has no planned menu to clear.");
      return;
    }
    if (!window.confirm(`Clear the planned menu for ${formatWeekRange(weekStart)}? Other weeks and months are not touched.`)) return;
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/v1/menus", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          centerId,
          kind: "PLANNED",
          items: keys.map((key) => {
            const [date, lineMeal, ageGroup, component] = key.split("|");
            return { date, meal: lineMeal, ageGroup, component, item: "" };
          }),
        }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Clear failed");
      setEdits((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => !keys.includes(key))));
      await loadWeek(weekStart, centerId);
      setNotice("This week's planned menu was cleared.");
    } catch (e) {
      setError(e.message || "Could not clear the week.");
    } finally {
      setSaving(false);
    }
  }

  async function saveLabels() {
    setError("");
    try {
      const res = await fetch("/api/v1/menus", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ centerId, componentLabels: labelDraft }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Save failed");
      setComponentLabels(data.componentLabels || {});
      setLabelDraft(null);
      setNotice("Component titles saved.");
    } catch (e) {
      setError(e.message || "Could not save the titles.");
    }
  }

  function changeCenter(next) {
    if (next === centerId) return;
    if (dirty && !window.confirm("You have unsaved menu changes. Switch centers without saving?")) return;
    setEdits({});
    setSaved({});
    setNotice("");
    setCenterId(next);
  }

  function printMenu() {
    const done = () => {
      document.body.classList.remove("printing-menu");
      window.removeEventListener("afterprint", done);
    };
    document.body.classList.add("printing-menu");
    window.addEventListener("afterprint", done);
    window.print();
  }

  const weekIsEmpty =
    !loading &&
    !Object.keys(saved).some((key) => dayKeys.includes(key.slice(0, 10)) && key.endsWith("|PLANNED"));
  const today = toDateKey(new Date());

  return (
    <div className="menu-print-area space-y-4 rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800 sm:p-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className={`text-2xl font-black uppercase tracking-tight ${NAVY}`}>{title}</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {subtitle || (mode === "admin" ? "Plan Meals" : mode === "kitchen" ? "Plan and Record Meals" : "Planned Meals")}
            {meal && mealKeys.includes(mealKey) ? ` – ${meal.label}` : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="menu-no-print inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
            onClick={() => setWeekStart((d) => addDays(d, -7))}
          >
            <span aria-hidden>‹</span> Previous Week
          </button>
          <div className={`flex items-center gap-2 px-2 text-base font-extrabold sm:text-lg ${NAVY}`}>
            <CalendarIcon />
            {formatWeekRange(weekStart)}
          </div>
          <button
            type="button"
            className="menu-no-print inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
            onClick={() => setWeekStart((d) => addDays(d, 7))}
          >
            Next Week <span aria-hidden>›</span>
          </button>
          {toDateKey(weekStart) !== toDateKey(weekStartOf(new Date())) && (
            <button
              type="button"
              className="menu-no-print text-sm font-semibold text-blue-700 hover:underline dark:text-blue-300"
              onClick={() => setWeekStart(weekStartOf(new Date()))}
            >
              This week
            </button>
          )}
        </div>

        <div className="menu-no-print flex flex-wrap items-center gap-2">
          {centers.length > 1 && (
            <select
              value={centerId}
              onChange={(e) => changeCenter(e.target.value)}
              aria-label="Center"
              className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
            >
              {centers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
          {mode === "admin" && meals.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => copyFrom("week")}
                disabled={dirty || copying || loading}
                title={dirty ? "Save your changes before copying" : "Fill empty lines from the previous week"}
                className="rounded-md bg-[#1d4f6e] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#245d80] disabled:cursor-not-allowed disabled:opacity-50"
              >
                Copy Previous Week
              </button>
              <button
                type="button"
                onClick={() => copyFrom("month")}
                disabled={dirty || copying || loading}
                title={dirty ? "Save your changes before copying" : "Fill this whole month's empty lines from last month"}
                className="rounded-md bg-[#1d4f6e] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#245d80] disabled:cursor-not-allowed disabled:opacity-50"
              >
                Copy Previous Month
              </button>
              <button
                type="button"
                onClick={clearWeek}
                disabled={dirty || saving || loading}
                title={dirty ? "Save your changes first" : "Clear this week's planned menu only"}
                className="rounded-md border border-red-300 bg-white px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-gray-800"
              >
                Clear Week
              </button>
              <button
                type="button"
                onClick={() => setLabelDraft(labelDraft ? null : Object.fromEntries(Object.keys(COMPONENTS).map((k) => [k, componentLabels[k] || ""])))}
                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-bold text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
              >
                Edit Component Titles
              </button>
            </>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={save}
              disabled={!dirty || saving}
              className="rounded-lg bg-[#0b2a5b] px-4 py-1.5 text-sm font-bold text-white hover:bg-[#123a78] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? "Saving..." : dirty ? `Save changes (${changedLines.length})` : "Saved"}
            </button>
          )}
          <button
            type="button"
            onClick={printMenu}
            className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
          >
            <PrintIcon /> Print / Export
          </button>
        </div>
      </div>

      {(error || notice) && (
        <div
          role="status"
          className={`menu-no-print rounded-lg px-3 py-2 text-sm font-semibold ${
            error
              ? "bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-300"
              : "bg-green-50 text-green-700 dark:bg-green-900/20 dark:text-green-300"
          }`}
        >
          {error || notice}
        </div>
      )}

      {labelDraft ? (
        <div className="menu-no-print rounded-xl border border-blue-200 bg-blue-50/50 p-3 dark:border-gray-700 dark:bg-gray-900/40">
          <div className={`mb-2 text-sm font-black ${NAVY}`}>Component Titles</div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {Object.entries(COMPONENTS).map(([key, standard]) => (
              <label key={key} className="text-xs font-semibold text-gray-600 dark:text-gray-300">
                {standard}
                <input
                  value={labelDraft[key]}
                  onChange={(e) => setLabelDraft((d) => ({ ...d, [key]: e.target.value }))}
                  placeholder={standard}
                  maxLength={60}
                  className="mt-1 block w-full rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm dark:border-gray-600 dark:bg-gray-800"
                />
              </label>
            ))}
          </div>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={saveLabels} className="rounded-lg bg-[#0b2a5b] px-4 py-1.5 text-sm font-bold text-white">Save Titles</button>
            <button type="button" onClick={() => setLabelDraft(null)} className="rounded-lg border border-gray-300 px-4 py-1.5 text-sm font-semibold">Cancel</button>
            <span className="self-center text-xs text-gray-500">Leave a title blank to use the standard one.</span>
          </div>
        </div>
      ) : null}

      {/* Meal tabs */}
      <div className="menu-no-print overflow-x-auto">
        <div role="tablist" className="inline-flex min-w-max rounded-xl border border-gray-200 dark:border-gray-700">
          {meals.map((m) => {
            const active = m.key === mealKey;
            return (
              <button
                key={m.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setMealKey(m.key)}
                className={`flex items-center gap-2 border-b-2 border-r border-r-gray-200 px-5 py-2.5 text-sm font-bold last:border-r-0 dark:border-r-gray-700 ${
                  active
                    ? `${TAB_ACTIVE[m.key]} ${NAVY}`
                    : "border-b-transparent text-gray-700 hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-gray-700/40"
                }`}
              >
                <MealIcon name={m.icon} />
                {m.label}
              </button>
            );
          })}
        </div>
      </div>

      {!loading && meals.length === 0 && !error && (
        <p className="rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
          {centers.length === 0
            ? "You are not linked to a center yet."
            : "This center does not provide any meals yet. Meals are chosen on the center's Care & Schedule tab."}
        </p>
      )}

      {mode !== "admin" && meals.length > 0 && weekIsEmpty && !error && (
        <p className="menu-no-print rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
          The menu for this week has not been posted yet.
        </p>
      )}

      {/* Grid */}
      <div className="overflow-x-auto">
        <table
          className={`w-full min-w-[980px] table-fixed border-collapse text-left ${loading ? "opacity-60" : ""}`}
          aria-busy={loading}
        >
          <thead>
            <tr>
              <th className={`w-[130px] border border-gray-200 px-2 py-3 text-center text-xs font-black uppercase dark:border-gray-700 ${NAVY}`}>
                Age Groups
              </th>
              {days.map((day, i) => (
                <th
                  key={dayKeys[i]}
                  className={`border border-gray-200 px-2 py-2 text-center dark:border-gray-700 ${NAVY} ${
                    dayKeys[i] === today ? "bg-amber-50/70 dark:bg-amber-900/10" : ""
                  }`}
                >
                  <div className="text-sm font-black uppercase">
                    {day.toLocaleDateString("en-US", { weekday: "long" })}
                  </div>
                  <div className="text-xs font-bold">
                    {day.toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ageGroups.map((group) => {
              const tone = TONES[group.tone] || TONES.green;
              const components = componentsFor(mealKey, group.key);
              return (
                <tr key={group.key}>
                  <th scope="row" className={`border border-gray-200 px-2 py-3 text-center align-middle dark:border-gray-700 ${tone.row}`}>
                    <div className={`flex flex-col items-center gap-1 ${tone.label}`}>
                      <AgeIcon group={group.key} />
                      <span className="text-sm font-black leading-tight">{group.label}</span>
                      {group.range && <span className="text-[11px] font-semibold">({group.range})</span>}
                    </div>
                  </th>
                  {dayKeys.map((date) => (
                    <td key={date} className="border border-gray-200 p-1.5 align-top dark:border-gray-700">
                      <div className="space-y-1.5">
                        {(mode === "kitchen" ? ["PLANNED", "SERVED"] : ["PLANNED"]).map((kind) => (
                          <div key={kind} className={`overflow-hidden rounded-lg border ${tone.card}`}>
                            <div className={`flex items-center justify-between gap-1 px-2 py-1.5 text-[10px] font-black uppercase tracking-wide ${tone.head}`}>
                              <span>{kind === "SERVED" ? "Actually Served" : "Planned Menu"}</span>
                              {kind === "SERVED" && editKind === "SERVED" ? (
                                <button
                                  type="button"
                                  onClick={() => copyPlannedToServed(date, group.key)}
                                  title="Copy the planned menu into Actually Served"
                                  aria-label={`Copy planned menu to Actually Served, ${group.label}, ${date}`}
                                  className="menu-no-print inline-flex items-center gap-0.5 rounded bg-white/80 px-1.5 py-0.5 normal-case tracking-normal text-blue-700 hover:bg-white"
                                >
                                  <CopyIcon /> Copy
                                </button>
                              ) : null}
                              {kind === editKind && ageGroups.length > 1 ? (
                                <select
                                  value=""
                                  onChange={(e) => copyFromAgeGroup(date, group.key, e.target.value, kind)}
                                  aria-label={`Copy ${kind === "SERVED" ? "actually served" : "planned"} menu from another age group, ${group.label}, ${date}`}
                                  title="Copy from another age group"
                                  className="menu-no-print max-w-[90px] rounded border-0 bg-white/80 px-1 py-0 text-[10px] normal-case tracking-normal text-blue-700"
                                >
                                  <option value="">Copy from…</option>
                                  {ageGroups.filter((g) => g.key !== group.key).map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
                                </select>
                              ) : null}
                            </div>
                            <div className="space-y-1.5 px-2 py-2">
                              {components.map((component) => {
                                const key = lineKey(date, mealKey, group.key, component, kind);
                                const label = labelOf(component);
                                const value = valueFor(key);
                                const planned = saved[lineKey(date, mealKey, group.key, component, "PLANNED")] || "";
                                const lineLabel = `${meal?.label}, ${group.label}, ${date}: ${label}${kind === "SERVED" ? " (served)" : ""}`;
                                return (
                                  <label key={component} className="flex items-end gap-1.5 text-[11px] text-gray-700 dark:text-gray-300">
                                    <span className="w-[48%] shrink-0 leading-tight">{label}</span>
                                    {kind === editKind ? (
                                      <input
                                        type="text"
                                        value={value}
                                        maxLength={MAX_ITEM_LENGTH}
                                        onChange={(e) => setValue(key, e.target.value)}
                                        aria-label={lineLabel}
                                        className={`min-w-0 flex-1 border-0 border-b bg-transparent px-0.5 py-0 text-[11px] font-semibold text-[#0b2a5b] focus:border-blue-600 focus:outline-none focus:ring-0 dark:text-blue-100 ${
                                          key in edits && edits[key].trim() !== (saved[key] || "")
                                            ? "border-amber-500"
                                            : "border-gray-300 dark:border-gray-600"
                                        }`}
                                      />
                                    ) : (
                                      <span
                                        className={`min-w-0 flex-1 border-b border-gray-200 px-0.5 font-semibold dark:border-gray-700 ${
                                          value ? "text-[#0b2a5b] dark:text-blue-100" : "text-gray-300 dark:text-gray-600"
                                        }`}
                                      >
                                        {value || "—"}
                                      </span>
                                    )}
                                    {kind === "SERVED" && kind === editKind && (
                                      <button
                                        type="button"
                                        onClick={() => setValue(key, planned)}
                                        disabled={!planned || value === planned}
                                        title={planned ? `Copy planned: ${planned}` : "Nothing planned for this line"}
                                        aria-label={`Copy planned to ${lineLabel}`}
                                        className="menu-no-print shrink-0 rounded p-0.5 text-gray-500 hover:bg-gray-100 hover:text-blue-700 disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent dark:hover:bg-gray-700"
                                      >
                                        <CopyIcon />
                                      </button>
                                    )}
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                        {mode === "kitchen" && (group.key === "youngerInfants" || group.key === "olderInfants") && (
                          <InfantPortionsButton
                            summary={portionSummary[`${date}|${group.key}`]}
                            tone={tone}
                            onClick={() => setPortionPanel({ date, ageGroup: group.key })}
                          />
                        )}
                      </div>
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {portionPanel && (
        <InfantPortionsPanel
          centerId={centerId}
          date={portionPanel.date}
          meal={mealKey}
          ageGroup={portionPanel.ageGroup}
          onClose={() => setPortionPanel(null)}
          onSaved={async () => {
            setPortionPanel(null);
            await loadPortions();
          }}
        />
      )}

      {/* Quick reference */}
      {meal && meals.length > 0 && (
      <div className="flex gap-3 rounded-xl bg-blue-50 px-4 py-3 dark:bg-blue-900/20">
        <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-600 text-sm font-black text-white">
          i
        </span>
        <div className="text-xs text-[#0b2a5b] dark:text-blue-100">
          <div className="mb-1 text-sm font-extrabold text-blue-700 dark:text-blue-300">
            {meal.label} Requirements (Quick Reference)
          </div>
          {requirementsFor(mealKey).map(([who, what]) => (
            <div key={who}>
              <span className="font-bold">{who}:</span> {what}
            </div>
          ))}
          <div className="mt-0.5">Follow USDA CACFP meal pattern requirements for portion sizes and age groups.</div>
        </div>
      </div>
      )}
    </div>
  );
}

function InfantPortionsButton({ summary, tone, onClick }) {
  const done = summary && summary.total > 0 && summary.recorded >= summary.total;
  return (
    <button
      type="button"
      onClick={onClick}
      className={`menu-no-print flex w-full items-center gap-2 rounded-lg border px-2 py-1.5 text-left ${tone.card}`}
    >
      <span aria-hidden className={done ? "text-emerald-600" : tone.label}>{done ? "✔" : "🍼"}</span>
      <span className="min-w-0 flex-1">
        <span className={`block text-[11px] font-black ${tone.label}`}>Infant Portions</span>
        <span className="block text-[10px] text-gray-600 dark:text-gray-400">
          {summary ? `${summary.recorded} of ${summary.total} recorded` : "Enter portions"}
        </span>
      </span>
      <span aria-hidden className={tone.label}>›</span>
    </button>
  );
}

function shortDate(dateKey) {
  return dateKey ? parseDateKey(dateKey).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
}

// ---- Icons ---------------------------------------------------------------

function Svg({ children, className = "h-5 w-5" }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      {children}
    </svg>
  );
}

function CalendarIcon() {
  return (
    <Svg>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M16 3v4M8 3v4M3 10h18M8 14h2M14 14h2M8 17h2M14 17h2" />
    </Svg>
  );
}

function CopyIcon() {
  return (
    <Svg className="h-3.5 w-3.5">
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </Svg>
  );
}

function PrintIcon() {
  return (
    <Svg className="h-4 w-4">
      <path d="M6 9V3h12v6M6 18H4a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-2" />
      <rect x="6" y="14" width="12" height="7" rx="1" />
    </Svg>
  );
}

function MealIcon({ name }) {
  switch (name) {
    case "sun":
      return (
        <Svg className="h-5 w-5 text-amber-500">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </Svg>
      );
    case "apple":
      return (
        <Svg className="h-5 w-5 text-green-600">
          <path d="M12 7c-1.5-1-5-1.5-6.5 1.5S5 16 7.5 19c1.3 1.6 2.7 1.8 4.5 1 1.8.8 3.2.6 4.5-1 2.5-3 3.5-7.5 2-10.5S13.5 6 12 7z" />
          <path d="M12 7c0-2 1-3.5 3-4" />
        </Svg>
      );
    case "plate":
      return (
        <Svg className="h-5 w-5 text-blue-600">
          <circle cx="12" cy="12" r="6" />
          <circle cx="12" cy="12" r="3" />
          <path d="M3 5v5a1.5 1.5 0 0 0 1.5 1.5V19M21 5c-1.2.8-1.5 2.5-1.5 4.5 0 1.2.5 2 1.5 2.3V19" />
        </Svg>
      );
    case "cup":
      return (
        <Svg className="h-5 w-5 text-purple-600">
          <path d="M5 8h11v7a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4V8zM16 10h1.5a2.5 2.5 0 0 1 0 5H16M8 3v2M12 3v2" />
        </Svg>
      );
    case "cloche":
      return (
        <Svg className="h-5 w-5 text-orange-500">
          <path d="M4 17a8 8 0 0 1 16 0M2 17h20M12 7V5M10 5h4" />
        </Svg>
      );
    case "moon":
      return (
        <Svg className="h-5 w-5 text-cyan-600">
          <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />
        </Svg>
      );
    default:
      return null;
  }
}

function AgeIcon({ group }) {
  if (String(group).startsWith("children")) {
    return (
      <Svg className="h-10 w-10">
        <circle cx="12" cy="6" r="3" />
        <path d="M9 4.5c1-1.5 5-1.5 6 0M7 11h10M12 9v7M12 16l-3 5M12 16l3 5M7 11l-1 4M17 11l1 4" />
      </Svg>
    );
  }
  return (
    <Svg className="h-10 w-10">
      <circle cx="12" cy="8" r="4.5" />
      <path d="M10.5 7.5h.01M13.5 7.5h.01M10.8 9.8c.7.5 1.7.5 2.4 0" />
      <path d="M7.5 21v-3.5a4.5 4.5 0 0 1 9 0V21M10 17h4" />
      {group === "youngerInfants" && <path d="M12 3.5c0-1 1-1.5 1.5-1" />}
    </Svg>
  );
}
