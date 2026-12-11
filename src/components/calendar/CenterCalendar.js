import ConfirmDialog from "@/components/ui/ConfirmDialog";
import MonthlyCalendar from "@/components/calendar/MonthlyCalendar";
import useRememberedState from "@/hooks/useRememberedState";
import { apiJson } from "@/lib/api";
import { CALENDAR_KINDS } from "@/lib/calendarColors";
import { EVENT_ROLE_OPTIONS, EVENT_STAFF_ROLES, eventRolesLabel, formatDateInputValue, toCalendarDay } from "@/lib/calendar";
import { useEffect, useState, useCallback } from "react";

const EVENT_TYPES = [
  "HOLIDAY", "FIELD_TRIP", "PARENT_MEETING", "STAFF_MEETING",
  "PROFESSIONAL_DEVELOPMENT", "SPECIAL_EVENT", "OTHER",
];

const EVENT_TYPE_LABELS = {
  HOLIDAY: "Holiday",
  FIELD_TRIP: "Field Trip",
  PARENT_MEETING: "Parent Meeting",
  STAFF_MEETING: "Staff Meeting",
  PROFESSIONAL_DEVELOPMENT: "Professional Development",
  SPECIAL_EVENT: "Special Event",
  OTHER: "Other",
};

const EVENT_TYPE_ICONS = {
  HOLIDAY: "\ud83c\udf34",
  FIELD_TRIP: "\ud83d\ude8c",
  PARENT_MEETING: "\ud83e\uddd1\u200d\ud83e\udd1d\u200d\ud83e\uddd1",
  STAFF_MEETING: "\ud83d\udcbc",
  PROFESSIONAL_DEVELOPMENT: "\ud83c\udf93",
  SPECIAL_EVENT: "\u2b50",
  OTHER: "\ud83d\udcc5",
};

const SOURCE_BADGE = {
  event: { bg: "#eef2ff", text: "#4338ca", border: "#c7d2fe", label: "Event", icon: "\ud83d\udcc5" },
  shift: { bg: "#eff6ff", text: "#1d4ed8", border: "#bfdbfe", label: "Shift", icon: "\u23f0" },
  timeoff: { bg: "#ecfdf5", text: "#047857", border: "#a7f3d0", label: "Time Off", icon: "\ud83c\udfd6\ufe0f" },
  birthday: { bg: "#fdf2f8", text: "#be185d", border: "#fbcfe8", label: "Birthday", icon: "\ud83c\udf82" },
  studentBirthday: { bg: "#fffbeb", text: "#b45309", border: "#fde68a", label: "Student Birthday", icon: "\ud83e\uddd2" },
};

const SHIFT_POSITIONS = ["Teacher", "Assistant Teacher", "Lead Teacher", "Substitute", "Admin Staff", "Other"];

const EMPTY_SHIFT_FORM = { userId: "", date: "", startTime: "08:00", endTime: "16:00", position: "Teacher", notes: "" };

const FILTER_ITEMS = [
  { key: "events", label: "Events", color: "#6366f1", lightBg: "#eef2ff", icon: "\ud83d\udcc5" },
  { key: "shifts", label: "Shifts", color: "#3b82f6", lightBg: "#eff6ff", icon: "\u23f0" },
  { key: "timeOff", label: "Time Off", color: "#10b981", lightBg: "#ecfdf5", icon: "\ud83c\udfd6\ufe0f" },
  { key: "birthdays", label: "Staff Birthdays", color: "#db2777", lightBg: "#fdf2f8", icon: "\ud83c\udf82" },
  { key: "studentBirthdays", label: "Student Birthdays", color: "#b45309", lightBg: "#fffbeb", icon: "\ud83e\uddd2" },
];

function toDateInput(value, options = {}) {
  return formatDateInputValue(value, options);
}

function formatDateTimeRange(start, end) {
  if (!start || !end) return "";
  const startDate = new Date(start);
  const endDate = new Date(end);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return "";

  const sameDay =
    startDate.getFullYear() === endDate.getFullYear() &&
    startDate.getMonth() === endDate.getMonth() &&
    startDate.getDate() === endDate.getDate();

  if (sameDay) {
    return `${startDate.toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    })} - ${endDate.toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    })}`;
  }

  const dateTimeOptions = {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  };

  return `${startDate.toLocaleString(undefined, dateTimeOptions)} - ${endDate.toLocaleString(undefined, dateTimeOptions)}`;
}

function toItemCalendarDay(item, fieldName) {
  return toCalendarDay(item?.[fieldName], { allDay: !!item?._raw?.allDay });
}

function hoursBetween(start, end) {
  if (!start || !end) return 0;
  const startDate = new Date(start);
  const endDate = new Date(end);
  const diff = (endDate - startDate) / (1000 * 60 * 60);
  return Number.isFinite(diff) && diff > 0 ? diff : 0;
}

function timeInput(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const EMPTY_EVENT_FORM = { title: "", description: "", startDate: "", endDate: "", startTime: "08:00", endTime: "16:00", allDay: true, type: "OTHER", color: "", roles: [] };

/**
 * The center calendar: events, shifts, time off and birthdays. Admins add and
 * edit events; coaches and HR get the same view to read (client request
 * 2026-10-29). Events can be limited to some roles ("Apply to Roles").
 */
export default function CenterCalendar({ Layout, canManage = false, eyebrow = "Calendar" }) {
  const [centers, setCenters] = useState([]);
  const [centerId, setCenterId] = useState("");
  const [calYear, setCalYear] = useState(new Date().getFullYear());
  const [calMonth, setCalMonth] = useState(new Date().getMonth());
  const [calData, setCalData] = useState({ events: [], shifts: [], timeOff: [], pendingTimeOff: [], birthdays: [], studentBirthdays: [] });
  // The ticked filters stay as they were left (client sheet 10-29 (15), row 26).
  const [filters, setFilters] = useRememberedState(
    "center-calendar:filters",
    { events: true, shifts: true, timeOff: true, birthdays: true, studentBirthdays: true },
    { storage: "local" },
  );
  const [selectedDay, setSelectedDay] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [editingEvent, setEditingEvent] = useState(null);
  const [form, setForm] = useState(EMPTY_EVENT_FORM);
  const [, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [showShiftForm, setShowShiftForm] = useState(false);
  const [editingShift, setEditingShift] = useState(null);
  const [shiftForm, setShiftForm] = useState(EMPTY_SHIFT_FORM);

  // Auto-dismiss notifications
  useEffect(() => {
    if (success) { const t = setTimeout(() => setSuccess(""), 3000); return () => clearTimeout(t); }
  }, [success]);
  useEffect(() => {
    if (error) { const t = setTimeout(() => setError(""), 5000); return () => clearTimeout(t); }
  }, [error]);

  useEffect(() => {
    (async () => {
      try {
        const c = await apiJson("/api/v1/centers");
        const arr = Array.isArray(c) ? c : [];
        setCenters(arr);
        if (arr.length === 1) setCenterId(arr[0].id);
      } catch (err) { setError(err.message || "Failed to load centers"); } finally { setLoading(false); }
    })();
  }, []);

  const loadCalendar = useCallback(async () => {
    if (!centerId) return;
    try {
      const from = new Date(calYear, calMonth, 1).toISOString();
      const to = new Date(calYear, calMonth + 1, 0, 23, 59, 59, 999).toISOString();
      const data = await apiJson(`/api/v1/calendar?centerId=${centerId}&from=${from}&to=${to}`);
      setCalData(data);
    } catch (err) { setError(err.message || "Failed to load calendar data"); }
  }, [centerId, calYear, calMonth]);

  useEffect(() => { loadCalendar(); }, [loadCalendar]);

  // Staff for the Edit Shift form.
  const [staffUsers, setStaffUsers] = useState([]);
  useEffect(() => {
    if (!centerId || !canManage) {
      setStaffUsers([]);
      return;
    }
    apiJson(`/api/v1/users?employedOnly=true&centerId=${centerId}&staffOnly=true`)
      .then((users) => setStaffUsers(Array.isArray(users) ? users : []))
      .catch(() => setStaffUsers([]));
  }, [centerId, canManage]);

  const normalizedEvents = (() => {
    const items = [];
    if (filters.events && calData.events) {
      for (const evt of calData.events) {
        items.push({
          id: evt.id, _source: "event", type: evt.type, status: "ACTIVE",
          startDate: evt.startDate, endDate: evt.endDate,
          allDay: evt.allDay,
          user: evt.createdBy, label: evt.title, _raw: evt,
        });
      }
    }
    if (filters.shifts && calData.shifts) {
      for (const s of calData.shifts) {
        items.push({
          id: s.id, _source: "shift", type: "Shift", status: "ACTIVE",
          startDate: s.date, endDate: s.date, allDay: true,
          user: s.user, label: `${s.user?.name || "\u2014"} ${s.startTime}\u2013${s.endTime}`,
          _raw: { ...s, allDay: true },
        });
      }
    }
    if (filters.timeOff && calData.timeOff) {
      for (const t of calData.timeOff) {
        items.push({
          id: t.id, _source: "timeoff", type: t.type, status: t.status,
          startDate: t.startDate, endDate: t.endDate,
          user: t.user,
          label: t.user?.name || "\u2014",
          _raw: t,
        });
      }
    }
    if (filters.birthdays && calData.birthdays) {
      for (const b of calData.birthdays) {
        items.push({
          id: b.id, _source: "birthday", type: "Birthday", status: "ACTIVE",
          startDate: b.date, endDate: b.date, allDay: true,
          user: b.user,
          label: `${b.user?.name || "\u2014"}'s Birthday`,
          _raw: { ...b, allDay: true },
        });
      }
    }
    // Children's birthdays (client sheet 10-29 (15), row 24).
    if (filters.studentBirthdays && calData.studentBirthdays) {
      for (const b of calData.studentBirthdays) {
        items.push({
          id: b.id, _source: "studentBirthday", type: "Birthday", status: "ACTIVE",
          startDate: b.date, endDate: b.date, allDay: true,
          user: b.user,
          label: `${b.user?.name || "\u2014"}'s Birthday`,
          _raw: { ...b, allDay: true },
        });
      }
    }
    return items;
  })();

  function getDayItems(day) {
    if (!day) return [];
    const d = new Date(calYear, calMonth, day);
    return normalizedEvents.filter(evt => {
      const s = toItemCalendarDay(evt, "startDate");
      const e = toItemCalendarDay(evt, "endDate");
      if (!s || !e) return false;
      return d >= s && d <= e;
    });
  }

  function resetForm() {
    setForm(EMPTY_EVENT_FORM);
    setEditingEvent(null);
  }

  function startEdit(evt) {
    setEditingEvent(evt);
    setForm({
      title: evt.title, description: evt.description || "",
      startDate: toDateInput(evt.startDate, { allDay: evt.allDay }),
      endDate: toDateInput(evt.endDate, { allDay: evt.allDay }),
      startTime: evt.allDay ? "08:00" : timeInput(evt.startDate) || "08:00",
      endTime: evt.allDay ? "16:00" : timeInput(evt.endDate) || "16:00",
      allDay: evt.allDay, type: evt.type, color: evt.color || "",
      roles: Array.isArray(evt.roles) ? evt.roles : [],
    });
    setShowForm(true);
  }

  function openNewEvent() {
    resetForm();
    if (selectedDay) {
      const dateStr = formatDateInputValue(new Date(calYear, calMonth, selectedDay));
      setForm(f => ({ ...f, startDate: dateStr, endDate: dateStr }));
    }
    setShowForm(true);
  }

  async function saveEvent(e) {
    e.preventDefault();
    setError(""); setSuccess("");
    if (!form.title || !form.startDate || !form.endDate) {
      setError("Title, start date, and end date are required"); return;
    }
    // Timed events send local date-times; all-day events send the dates.
    const toIso = (date, time) => new Date(`${date}T${time || "00:00"}`).toISOString();
    const payload = {
      title: form.title,
      description: form.description,
      allDay: form.allDay,
      type: form.type,
      color: form.color,
      roles: form.roles,
      startDate: form.allDay ? form.startDate : toIso(form.startDate, form.startTime),
      endDate: form.allDay ? form.endDate : toIso(form.endDate, form.endTime),
    };
    if (!form.allDay && payload.endDate < payload.startDate) {
      setError("End time cannot be before the start time"); return;
    }
    setSaving(true);
    try {
      if (editingEvent) {
        await apiJson(`/api/v1/events/${editingEvent.id}`, { method: "PUT", body: JSON.stringify(payload) });
        setSuccess("Event updated successfully");
      } else {
        await apiJson("/api/v1/events", { method: "POST", body: JSON.stringify({ ...payload, centerId }) });
        setSuccess("Event created successfully");
      }
      resetForm(); setShowForm(false);
      await loadCalendar();
    } catch (err) {
      setError(err.message || "Failed to save event");
    } finally { setSaving(false); }
  }

  async function deleteEvent(id) {
    try {
      await apiJson(`/api/v1/events/${id}`, { method: "DELETE" });
      setSuccess("Event deleted");
      setDeleteTarget(null);
      await loadCalendar();
    } catch (err) {
      setError(err.message || "Failed to delete event");
      setDeleteTarget(null);
    }
  }

  function closeShiftForm() {
    setShowShiftForm(false);
    setEditingShift(null);
    setShiftForm(EMPTY_SHIFT_FORM);
  }

  function startEditShift(shift) {
    setEditingShift(shift);
    setShiftForm({
      userId: shift.userId || shift.user?.id || "",
      date: toDateInput(shift.date, { allDay: true }),
      startTime: shift.startTime || "08:00",
      endTime: shift.endTime || "16:00",
      position: shift.position || "Teacher",
      notes: shift.notes || "",
    });
    setShowShiftForm(true);
  }

  async function saveShift(e) {
    e.preventDefault();
    setError(""); setSuccess("");
    if (!editingShift) return;
    if (!shiftForm.userId || !shiftForm.date || !shiftForm.startTime || !shiftForm.endTime) {
      setError("Staff, date, start time, and end time are required"); return;
    }
    setSaving(true);
    try {
      await apiJson(`/api/v1/shifts/${editingShift.id}`, { method: "PUT", body: JSON.stringify(shiftForm) });
      setSuccess("Shift updated");
      closeShiftForm();
      await loadCalendar();
    } catch (err) {
      setError(err.message || "Failed to update shift");
    } finally { setSaving(false); }
  }

  async function deleteShift(id) {
    try {
      await apiJson(`/api/v1/shifts/${id}`, { method: "DELETE" });
      setSuccess("Shift deleted");
      setDeleteTarget(null);
      await loadCalendar();
    } catch (err) {
      setError(err.message || "Failed to delete shift");
      setDeleteTarget(null);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    if (deleteTarget.source === "shift") await deleteShift(deleteTarget.id);
    else await deleteEvent(deleteTarget.id);
  }

  const shiftStaffOptions = (() => {
    const options = staffUsers.map(u => ({ id: u.id, name: u.name, email: u.email }));
    const current = editingShift?.user;
    if (current?.id && !options.some(u => u.id === current.id)) {
      options.unshift({ id: current.id, name: current.name || current.email || "(unlisted staff)", email: current.email || "" });
    }
    return options;
  })();
  const shiftPositionOptions = editingShift?.position && !SHIFT_POSITIONS.includes(editingShift.position)
    ? [editingShift.position, ...SHIFT_POSITIONS]
    : SHIFT_POSITIONS;

  const dayItems = getDayItems(selectedDay);
  const monthLabel = new Date(calYear, calMonth, 1).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });
  const hasCenter = !!centerId;
  const selectedDayDate = selectedDay ? new Date(calYear, calMonth, selectedDay) : null;
  const counts = {
    events: (calData.events || []).length,
    shifts: (calData.shifts || []).length,
    timeOff: (calData.timeOff || []).length,
    pendingTimeOff: (calData.pendingTimeOff || []).length,
    birthdays: (calData.birthdays || []).length,
    studentBirthdays: (calData.studentBirthdays || []).length,
  };

  function jumpToToday() {
    const t = new Date();
    setCalYear(t.getFullYear());
    setCalMonth(t.getMonth());
    setSelectedDay(t.getDate());
  }

  return (
    <Layout title="Calendar">
      <div style={{ maxWidth: 1240, margin: "0 auto", padding: "20px 16px" }}>

        {/* Toast notifications */}
        {(error || success) && (
          <div style={{
            position: "fixed", top: 16, right: 16, zIndex: 1000,
            maxWidth: 360, animation: "slideIn 0.25s ease-out",
          }}>
            {error && (
              <div style={{
                padding: "12px 16px", background: "var(--admin-error-bg)", color: "var(--admin-error-text)",
                borderRadius: 10, fontSize: 13, fontWeight: 600,
                border: "1px solid var(--admin-error-border)",
                boxShadow: "0 4px 12px rgba(0,0,0,0.1)",
                display: "flex", alignItems: "center", gap: 8,
              }}>
                <span style={{ fontSize: 16 }}>{"\u26a0\ufe0f"}</span>
                <span style={{ flex: 1 }}>{error}</span>
                <button onClick={() => setError("")} style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", fontSize: 14 }}>{"\u2715"}</button>
              </div>
            )}
            {success && (
              <div style={{
                padding: "12px 16px", background: "var(--admin-success-bg)", color: "var(--admin-success-text)",
                borderRadius: 10, fontSize: 13, fontWeight: 600,
                border: "1px solid var(--admin-success-border)",
                boxShadow: "0 4px 12px rgba(0,0,0,0.1)",
                display: "flex", alignItems: "center", gap: 8,
              }}>
                <span style={{ fontSize: 16 }}>{"\u2705"}</span>
                <span style={{ flex: 1 }}>{success}</span>
              </div>
            )}
          </div>
        )}

        {/* Page header */}
        <div
          style={{
            marginBottom: 20,
            border: "1px solid var(--admin-border)",
            borderRadius: 18,
            padding: 18,
            background: "linear-gradient(120deg, var(--admin-accent-bg), var(--admin-info-bg))",
            position: "relative",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              position: "absolute",
              inset: -120,
              background: "radial-gradient(circle, rgba(59,130,246,0.18), transparent 60%)",
              opacity: 0.7,
              pointerEvents: "none",
            }}
          />
          <div
            style={{
              position: "relative",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 16,
            }}
          >
            <div style={{ minWidth: 240 }}>
              <div style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                padding: "6px 12px",
                borderRadius: 999,
                border: "1px solid var(--admin-border)",
                background: "var(--admin-bg)",
                fontSize: 11,
                fontWeight: 800,
                letterSpacing: "0.06em",
                textTransform: "uppercase",
                color: "var(--admin-text-muted)",
              }}>
                {eyebrow}
              </div>
              <h1 style={{ fontSize: 28, fontWeight: 800, color: "var(--admin-text)", margin: "10px 0 0", lineHeight: 1.2 }}>
                {monthLabel}
              </h1>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              {(centers.length > 1 || (centers.length === 1 && !centerId)) && (
                <select
                  value={centerId}
                  onChange={e => { setCenterId(e.target.value); setSelectedDay(null); }}
                  style={{
                    padding: "10px 14px",
                    border: "1px solid var(--admin-border)",
                    borderRadius: 12,
                    fontSize: 13,
                    background: "var(--admin-bg)",
                    color: "var(--admin-text)",
                    fontWeight: 700,
                    cursor: "pointer",
                    minWidth: 180,
                    boxShadow: "0 1px 3px rgba(0,0,0,0.05)",
                  }}
                >
                  <option value="">{"Select center\u2026"}</option>
                  {centers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              )}
              <button
                type="button"
                onClick={jumpToToday}
                style={{
                  padding: "10px 14px",
                  background: "var(--admin-bg)",
                  color: "var(--admin-text-secondary)",
                  border: "1px solid var(--admin-border)",
                  borderRadius: 12,
                  fontWeight: 700,
                  fontSize: 13,
                  cursor: "pointer",
                }}
              >
                Jump to today
              </button>
              {canManage ? (
              <button
                type="button"
                onClick={openNewEvent}
                disabled={!hasCenter}
                style={{
                  padding: "10px 18px",
                  background: hasCenter ? "linear-gradient(90deg, #2563eb, #0ea5e9)" : "#94a3b8",
                  color: "#fff",
                  border: "none",
                  borderRadius: 12,
                  fontWeight: 800,
                  fontSize: 13,
                  cursor: hasCenter ? "pointer" : "not-allowed",
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  boxShadow: hasCenter ? "0 10px 24px rgba(37,99,235,0.2)" : "none",
                  transition: "all 0.15s ease",
                }}
              >
                <span style={{ fontSize: 16, lineHeight: 1 }}>+</span>
                Add Event
              </button>
              ) : null}
            </div>
          </div>
        </div>

        {/* Filter pills */}
        <div
          style={{
            display: "flex",
            gap: 10,
            marginBottom: 16,
            flexWrap: "wrap",
            alignItems: "center",
            padding: "10px 12px",
            borderRadius: 14,
            border: "1px solid var(--admin-border)",
            background: "var(--admin-bg)",
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 700, color: "var(--admin-text-faint)", marginRight: 4 }}>
            Filters
          </span>
          {FILTER_ITEMS.filter(f => f.key !== "studentBirthdays" || Array.isArray(calData.studentBirthdays)).map(f => {
            const active = filters[f.key];
            const count = counts[f.key];
            return (
              <button
                key={f.key}
                type="button"
                onClick={() => setFilters(prev => ({ ...prev, [f.key]: !prev[f.key] }))}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "6px 12px",
                  borderRadius: 999,
                  fontSize: 12,
                  fontWeight: 800,
                  border: active ? `2px solid ${f.color}` : "2px solid var(--admin-border)",
                  background: active ? f.lightBg : "var(--admin-bg)",
                  color: active ? f.color : "var(--admin-text-faint)",
                  cursor: "pointer",
                  transition: "all 0.15s ease",
                  opacity: active ? 1 : 0.65,
                }}
              >
                <span style={{ fontSize: 12 }}>{f.icon}</span>
                {f.label}
                <span style={{
                  padding: "2px 6px",
                  borderRadius: 999,
                  background: active ? "#ffffff" : "var(--admin-bg-tertiary)",
                  color: active ? f.color : "var(--admin-text-faint)",
                  fontSize: 11,
                  fontWeight: 800,
                }}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Event form modal overlay */}
        {showForm && (
          <div style={{
            position: "fixed", inset: 0, background: "var(--admin-modal-overlay, rgba(0,0,0,0.5))",
            zIndex: 900, display: "flex", alignItems: "center", justifyContent: "center",
            padding: 16, animation: "fadeIn 0.15s ease-out",
          }}
            onClick={e => { if (e.target === e.currentTarget) { resetForm(); setShowForm(false); } }}
          >
            <div style={{
              background: "var(--admin-bg)", borderRadius: 14, padding: 24,
              width: "100%", maxWidth: 520, maxHeight: "85vh", overflow: "auto",
              boxShadow: "0 20px 60px rgba(0,0,0,0.2)",
              animation: "slideUp 0.2s ease-out",
            }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
                <div>
                  <div style={{ fontWeight: 800, fontSize: 18, color: "var(--admin-text)" }}>
                    {editingEvent ? "Edit Event" : "New Event"}
                  </div>
                </div>
                <button type="button" onClick={() => { resetForm(); setShowForm(false); }}
                  style={{
                    width: 32, height: 32, display: "flex", alignItems: "center", justifyContent: "center",
                    background: "var(--admin-bg-tertiary)", border: "none", borderRadius: 8,
                    cursor: "pointer", fontSize: 14, color: "var(--admin-text-muted)",
                  }}
                >{"\u2715"}</button>
              </div>

              <form onSubmit={saveEvent}>
                {/* Title */}
                <div style={{ marginBottom: 14 }}>
                  <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "var(--admin-text-secondary)", marginBottom: 6 }}>
                    Event Title <span style={{ color: "#dc2626" }}>*</span>
                  </label>
                  <input
                    value={form.title}
                    onChange={e => setForm(f => ({ ...f, title: e.target.value }))}
                    placeholder="e.g. Spring Break, Staff Training..."
                    style={{
                      width: "100%", padding: "10px 12px", border: "1px solid var(--admin-border)",
                      borderRadius: 8, boxSizing: "border-box", fontSize: 14,
                      background: "var(--admin-bg)", color: "var(--admin-text)",
                      transition: "border-color 0.15s ease",
                    }}
                    onFocus={e => { e.target.style.borderColor = "#2563eb"; e.target.style.boxShadow = "0 0 0 3px rgba(37,99,235,0.1)"; }}
                    onBlur={e => { e.target.style.borderColor = "var(--admin-border)"; e.target.style.boxShadow = "none"; }}
                    autoFocus
                  />
                </div>

                {/* Date row */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 14 }}>
                  <div>
                    <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "var(--admin-text-secondary)", marginBottom: 6 }}>
                      Start Date <span style={{ color: "#dc2626" }}>*</span>
                    </label>
                    <input
                      type="date" value={form.startDate}
                      onChange={e => setForm(f => ({ ...f, startDate: e.target.value, endDate: f.endDate || e.target.value }))}
                      style={{
                        width: "100%", padding: "10px 12px", border: "1px solid var(--admin-border)",
                        borderRadius: 8, boxSizing: "border-box", fontSize: 13,
                        background: "var(--admin-bg)", color: "var(--admin-text)",
                      }}
                    />
                  </div>
                  <div>
                    <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "var(--admin-text-secondary)", marginBottom: 6 }}>
                      End Date <span style={{ color: "#dc2626" }}>*</span>
                    </label>
                    <input
                      type="date" value={form.endDate}
                      onChange={e => setForm(f => ({ ...f, endDate: e.target.value }))}
                      min={form.startDate || undefined}
                      style={{
                        width: "100%", padding: "10px 12px", border: "1px solid var(--admin-border)",
                        borderRadius: 8, boxSizing: "border-box", fontSize: 13,
                        background: "var(--admin-bg)", color: "var(--admin-text)",
                      }}
                    />
                  </div>
                </div>

                {/* Type + All Day row */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 12, marginBottom: 14, alignItems: "end" }}>
                  <div>
                    <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "var(--admin-text-secondary)", marginBottom: 6 }}>
                      Event Type
                    </label>
                    <select
                      value={form.type}
                      onChange={e => setForm(f => ({ ...f, type: e.target.value }))}
                      style={{
                        width: "100%", padding: "10px 12px", border: "1px solid var(--admin-border)",
                        borderRadius: 8, boxSizing: "border-box", fontSize: 13,
                        background: "var(--admin-bg)", color: "var(--admin-text)", cursor: "pointer",
                      }}
                    >
                      {EVENT_TYPES.map(t => (
                        <option key={t} value={t}>{EVENT_TYPE_ICONS[t]} {EVENT_TYPE_LABELS[t]}</option>
                      ))}
                    </select>
                  </div>
                  <label style={{
                    display: "flex", alignItems: "center", gap: 8, padding: "10px 14px",
                    background: form.allDay ? "var(--admin-accent-bg)" : "var(--admin-bg-tertiary)",
                    borderRadius: 8, cursor: "pointer",
                    border: form.allDay ? "1px solid var(--admin-accent-text)" : "1px solid var(--admin-border)",
                    transition: "all 0.15s ease",
                  }}>
                    <input
                      type="checkbox" checked={form.allDay}
                      onChange={e => setForm(f => ({ ...f, allDay: e.target.checked }))}
                      style={{ accentColor: "#2563eb" }}
                    />
                    <span style={{ fontSize: 13, fontWeight: 600, color: "var(--admin-text-secondary)", whiteSpace: "nowrap" }}>All Day</span>
                  </label>
                </div>

                {/* Start / End time for timed events (client mockup r038) */}
                {!form.allDay ? (
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 14 }}>
                    {[["startTime", "Start Time"], ["endTime", "End Time"]].map(([key, text]) => (
                      <div key={key}>
                        <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "var(--admin-text-secondary)", marginBottom: 6 }}>
                          {text}
                        </label>
                        <input
                          type="time" value={form[key]}
                          onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))}
                          style={{
                        width: "100%", padding: "10px 12px", border: "1px solid var(--admin-border)",
                        borderRadius: 8, boxSizing: "border-box", fontSize: 13,
                        background: "var(--admin-bg)", color: "var(--admin-text)",
                          }}
                        />
                      </div>
                    ))}
                  </div>
                ) : null}

                {/* Apply to Roles: none ticked shows the event to everyone */}
                <fieldset style={{ marginBottom: 14, border: "1px solid var(--admin-border)", borderRadius: 8, padding: "10px 12px" }}>
                  <legend style={{ fontSize: 12, fontWeight: 700, color: "var(--admin-text-secondary)", padding: "0 4px" }}>Apply to Roles</legend>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))", gap: 8 }}>
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: "var(--admin-text)" }}>
                      <input
                        type="checkbox"
                        checked={EVENT_STAFF_ROLES.every(r => form.roles.includes(r))}
                        onChange={e => setForm(f => ({
                          ...f,
                          roles: e.target.checked
                            ? [...new Set([...f.roles, ...EVENT_STAFF_ROLES])]
                            : f.roles.filter(r => !EVENT_STAFF_ROLES.includes(r)),
                        }))}
                        style={{ accentColor: "#2563eb" }}
                      />
                      All Staff
                    </label>
                    {EVENT_ROLE_OPTIONS.map(opt => (
                      <label key={opt.value} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: "var(--admin-text)" }}>
                        <input
                          type="checkbox"
                          checked={form.roles.includes(opt.value)}
                          onChange={e => setForm(f => ({
                            ...f,
                            roles: e.target.checked ? [...f.roles, opt.value] : f.roles.filter(r => r !== opt.value),
                          }))}
                          style={{ accentColor: "#2563eb" }}
                        />
                        {opt.label}
                      </label>
                    ))}
                  </div>
                  <div style={{ marginTop: 6, fontSize: 11, color: "var(--admin-text-faint)" }}>Leave all unticked to show the event to everyone.</div>
                </fieldset>

                {/* Description */}
                <div style={{ marginBottom: 20 }}>
                  <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "var(--admin-text-secondary)", marginBottom: 6 }}>
                    Description <span style={{ fontSize: 11, fontWeight: 400, color: "var(--admin-text-faint)" }}>(optional)</span>
                  </label>
                  <textarea
                    value={form.description}
                    onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
                    placeholder="Add any additional details..."
                    rows={3}
                    style={{
                      width: "100%", padding: "10px 12px", border: "1px solid var(--admin-border)",
                      borderRadius: 8, boxSizing: "border-box", resize: "vertical", fontSize: 13,
                      background: "var(--admin-bg)", color: "var(--admin-text)",
                      fontFamily: "inherit",
                    }}
                  />
                </div>

                {/* Actions */}
                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                  <button type="button" onClick={() => { resetForm(); setShowForm(false); }}
                    style={{
                      padding: "10px 20px", background: "var(--admin-bg-tertiary)",
                      color: "var(--admin-text-secondary)", border: "1px solid var(--admin-border)",
                      borderRadius: 8, fontWeight: 700, fontSize: 13, cursor: "pointer",
                    }}>
                    Cancel
                  </button>
                  <button type="submit" disabled={saving}
                    style={{
                      padding: "10px 24px", background: "#2563eb", color: "#fff",
                      border: "none", borderRadius: 8, fontWeight: 700, fontSize: 13,
                      cursor: saving ? "not-allowed" : "pointer", opacity: saving ? 0.6 : 1,
                      boxShadow: "0 2px 8px rgba(37,99,235,0.25)",
                      display: "flex", alignItems: "center", gap: 6,
                    }}>
                    {saving && <span style={{ display: "inline-block", width: 14, height: 14, border: "2px solid rgba(255,255,255,0.3)", borderTopColor: "#fff", borderRadius: "50%", animation: "spin 0.6s linear infinite" }} />}
                    {saving ? "Saving\u2026" : editingEvent ? "Update Event" : "Create Event"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {showShiftForm && (
          <div style={{
            position: "fixed", inset: 0, background: "var(--admin-modal-overlay, rgba(0,0,0,0.5))",
            zIndex: 900, display: "flex", alignItems: "center", justifyContent: "center",
            padding: 16, animation: "fadeIn 0.15s ease-out",
          }}
            onClick={e => { if (e.target === e.currentTarget) closeShiftForm(); }}
          >
            <div style={{
              background: "var(--admin-bg)", borderRadius: 14, padding: 24,
              width: "100%", maxWidth: 520, maxHeight: "85vh", overflow: "auto",
              boxShadow: "0 20px 60px rgba(0,0,0,0.2)",
              animation: "slideUp 0.2s ease-out",
            }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
                <div>
                  <div style={{ fontWeight: 800, fontSize: 18, color: "var(--admin-text)" }}>Edit Shift</div>
                  <div style={{ fontSize: 12, color: "var(--admin-text-muted)", marginTop: 2 }}>
                    Changes apply to this shift only
                  </div>
                </div>
                <button type="button" onClick={closeShiftForm}
                  style={{
                    width: 32, height: 32, display: "flex", alignItems: "center", justifyContent: "center",
                    background: "var(--admin-bg-tertiary)", border: "none", borderRadius: 8,
                    cursor: "pointer", fontSize: 14, color: "var(--admin-text-muted)",
                  }}
                >✕</button>
              </div>

              <form onSubmit={saveShift}>
                <div style={{ marginBottom: 14 }}>
                  <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "var(--admin-text-secondary)", marginBottom: 6 }}>
                    Staff Member <span style={{ color: "#dc2626" }}>*</span>
                  </label>
                  <select
                    value={shiftForm.userId}
                    onChange={e => setShiftForm(f => ({ ...f, userId: e.target.value }))}
                    style={{ width: "100%", padding: "10px 12px", border: "1px solid var(--admin-border)", borderRadius: 8, boxSizing: "border-box", fontSize: 13, background: "var(--admin-bg)", color: "var(--admin-text)" }}
                  >
                    <option value="">Select staff…</option>
                    {shiftStaffOptions.map(u => (
                      <option key={u.id} value={u.id}>{u.name || u.email}</option>
                    ))}
                  </select>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 14 }}>
                  <div>
                    <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "var(--admin-text-secondary)", marginBottom: 6 }}>
                      Date <span style={{ color: "#dc2626" }}>*</span>
                    </label>
                    <input type="date" value={shiftForm.date}
                      onChange={e => setShiftForm(f => ({ ...f, date: e.target.value }))}
                      style={{ width: "100%", padding: "10px 12px", border: "1px solid var(--admin-border)", borderRadius: 8, boxSizing: "border-box", fontSize: 13, background: "var(--admin-bg)", color: "var(--admin-text)" }}
                    />
                  </div>
                  <div>
                    <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "var(--admin-text-secondary)", marginBottom: 6 }}>Position</label>
                    <select
                      value={shiftForm.position}
                      onChange={e => setShiftForm(f => ({ ...f, position: e.target.value }))}
                      style={{ width: "100%", padding: "10px 12px", border: "1px solid var(--admin-border)", borderRadius: 8, boxSizing: "border-box", fontSize: 13, background: "var(--admin-bg)", color: "var(--admin-text)" }}
                    >
                      {shiftPositionOptions.map(pos => <option key={pos} value={pos}>{pos}</option>)}
                    </select>
                  </div>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 14 }}>
                  <div>
                    <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "var(--admin-text-secondary)", marginBottom: 6 }}>
                      Start Time <span style={{ color: "#dc2626" }}>*</span>
                    </label>
                    <input type="time" value={shiftForm.startTime}
                      onChange={e => setShiftForm(f => ({ ...f, startTime: e.target.value }))}
                      style={{ width: "100%", padding: "10px 12px", border: "1px solid var(--admin-border)", borderRadius: 8, boxSizing: "border-box", fontSize: 13, background: "var(--admin-bg)", color: "var(--admin-text)" }}
                    />
                  </div>
                  <div>
                    <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "var(--admin-text-secondary)", marginBottom: 6 }}>
                      End Time <span style={{ color: "#dc2626" }}>*</span>
                    </label>
                    <input type="time" value={shiftForm.endTime}
                      onChange={e => setShiftForm(f => ({ ...f, endTime: e.target.value }))}
                      style={{ width: "100%", padding: "10px 12px", border: "1px solid var(--admin-border)", borderRadius: 8, boxSizing: "border-box", fontSize: 13, background: "var(--admin-bg)", color: "var(--admin-text)" }}
                    />
                  </div>
                </div>

                <div style={{ marginBottom: 20 }}>
                  <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "var(--admin-text-secondary)", marginBottom: 6 }}>
                    Notes <span style={{ fontSize: 11, fontWeight: 400, color: "var(--admin-text-faint)" }}>(optional)</span>
                  </label>
                  <textarea
                    value={shiftForm.notes}
                    onChange={e => setShiftForm(f => ({ ...f, notes: e.target.value }))}
                    rows={3}
                    placeholder="Coverage details, room assignment…"
                    style={{
                      width: "100%", padding: "10px 12px", border: "1px solid var(--admin-border)",
                      borderRadius: 8, boxSizing: "border-box", resize: "vertical", fontSize: 13,
                      background: "var(--admin-bg)", color: "var(--admin-text)", fontFamily: "inherit",
                    }}
                  />
                </div>

                <div style={{ display: "flex", gap: 8, justifyContent: "space-between" }}>
                  <button type="button"
                    onClick={() => { const id = editingShift?.id; closeShiftForm(); if (id) setDeleteTarget({ id, source: "shift" }); }}
                    style={{
                      padding: "10px 20px", background: "var(--admin-bg)",
                      color: "var(--admin-danger-accent-text)", border: "1px solid var(--admin-border)",
                      borderRadius: 8, fontWeight: 700, fontSize: 13, cursor: "pointer",
                    }}>
                    Delete Shift
                  </button>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button type="button" onClick={closeShiftForm}
                      style={{
                        padding: "10px 20px", background: "var(--admin-bg-tertiary)",
                        color: "var(--admin-text-secondary)", border: "1px solid var(--admin-border)",
                        borderRadius: 8, fontWeight: 700, fontSize: 13, cursor: "pointer",
                      }}>
                      Cancel
                    </button>
                    <button type="submit" disabled={saving}
                      style={{
                        padding: "10px 24px", background: "#2563eb", color: "#fff",
                        border: "none", borderRadius: 8, fontWeight: 700, fontSize: 13,
                        cursor: saving ? "not-allowed" : "pointer", opacity: saving ? 0.6 : 1,
                        boxShadow: "0 2px 8px rgba(37,99,235,0.25)",
                        display: "flex", alignItems: "center", gap: 6,
                      }}>
                      {saving && <span style={{ display: "inline-block", width: 14, height: 14, border: "2px solid rgba(255,255,255,0.3)", borderTopColor: "#fff", borderRadius: "50%", animation: "spin 0.6s linear infinite" }} />}
                      {saving ? "Saving…" : "Update Shift"}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Calendar + Day detail */}
        {centerId ? (
          <div className="admin-calendar-grid" style={{ display: "grid", gridTemplateColumns: selectedDay ? "1fr 340px" : "1fr", gap: 20, alignItems: "start" }}>
            {/* Calendar card */}
            <div style={{
              background: "var(--admin-bg)", border: "1px solid var(--admin-border)",
              borderRadius: 18, padding: 20,
              boxShadow: "0 10px 24px rgba(15,23,42,0.06)",
            }}>
              <div style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 14,
                paddingBottom: 8,
                borderBottom: "1px solid var(--admin-border-light)",
              }}>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 800, color: "var(--admin-text-faint)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                    Calendar view
                  </div>
                  <div style={{ fontSize: 16, fontWeight: 800, color: "var(--admin-text)" }}>
                    {monthLabel}
                  </div>
                </div>
                {selectedDayDate && (
                  <div style={{
                    padding: "6px 10px",
                    borderRadius: 10,
                    background: "var(--admin-bg-secondary)",
                    border: "1px solid var(--admin-border)",
                    fontSize: 12,
                    fontWeight: 700,
                    color: "var(--admin-text-secondary)",
                  }}>
                    Selected: {selectedDayDate.toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                  </div>
                )}
              </div>
              <MonthlyCalendar
                legendKinds={Object.keys(CALENDAR_KINDS).filter((kind) => kind !== "studentBirthday" || Array.isArray(calData.studentBirthdays))}
                year={calYear}
                month={calMonth}
                events={normalizedEvents}
                onMonthChange={(y, m) => { setCalYear(y); setCalMonth(m); setSelectedDay(null); }}
                onDayClick={setSelectedDay}
                selectedDay={selectedDay}
              />
            </div>

            {/* Day detail panel */}
            {selectedDay && (
              <div className="admin-calendar-daypanel" style={{
                background: "var(--admin-bg)", border: "1px solid var(--admin-border)",
                borderRadius: 16, overflow: "hidden",
                boxShadow: "0 10px 24px rgba(15,23,42,0.08)",
                animation: "slideIn 0.2s ease-out",
                position: "sticky", top: 16,
              }}>
                {/* Day header */}
                <div style={{
                  padding: "16px 20px", background: "var(--admin-bg-secondary)",
                  borderBottom: "1px solid var(--admin-border)",
                  display: "flex", justifyContent: "space-between", alignItems: "center",
                }}>
                  <div>
                    <div style={{ fontSize: 11, fontWeight: 800, color: "var(--admin-text-faint)", textTransform: "uppercase", letterSpacing: "0.08em" }}>
                      {selectedDayDate.toLocaleDateString(undefined, { weekday: "long" })}
                    </div>
                    <div style={{ fontSize: 20, fontWeight: 800, color: "var(--admin-text)", lineHeight: 1.2 }}>
                      {selectedDayDate.toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                    </div>
                  </div>
                  <button type="button" onClick={() => setSelectedDay(null)} aria-label="Close day detail"
                    style={{
                      width: 30, height: 30, display: "flex", alignItems: "center", justifyContent: "center",
                      background: "var(--admin-bg-tertiary)", border: "none", borderRadius: 8,
                      cursor: "pointer", fontSize: 12, color: "var(--admin-text-muted)",
                      transition: "all 0.15s ease",
                    }}
                    onMouseEnter={e => { e.currentTarget.style.background = "var(--admin-border)"; }}
                    onMouseLeave={e => { e.currentTarget.style.background = "var(--admin-bg-tertiary)"; }}
                  >{"\u2715"}</button>
                </div>

                {/* Day items */}
                <div style={{ padding: "12px 16px" }}>
                  <div style={{
                    display: "flex", justifyContent: "space-between", alignItems: "center",
                    marginBottom: 12, padding: "0 4px",
                  }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: "var(--admin-text-muted)" }}>
                      {dayItems.length} item{dayItems.length !== 1 ? "s" : ""}
                    </span>
                    {canManage ? (
                    <button
                      type="button"
                      onClick={openNewEvent}
                      style={{
                        fontSize: 11, fontWeight: 800, padding: "6px 12px",
                        background: "linear-gradient(90deg, #2563eb, #0ea5e9)",
                        color: "#fff",
                        border: "none", borderRadius: 8, cursor: "pointer",
                      }}
                    >
                      + Add
                    </button>
                    ) : null}
                  </div>

                  {dayItems.length === 0 && (
                    <div style={{
                      textAlign: "center", padding: "28px 16px",
                      color: "var(--admin-text-faint)", fontSize: 13,
                    }}>
                      <div style={{ fontSize: 28, marginBottom: 8, opacity: 0.4 }}>{"\ud83d\udcc5"}</div>
                      <div style={{ fontWeight: 600 }}>No events this day</div>
                      {canManage ? <div style={{ fontSize: 12, marginTop: 4 }}>Click &quot;+ Add&quot; to create one</div> : null}
                    </div>
                  )}

                  {dayItems.map(item => {
                    const badge = SOURCE_BADGE[item._source] || SOURCE_BADGE.event;
                    const timeRange = item._source === "timeoff"
                      ? formatDateTimeRange(item._raw?.startDate, item._raw?.endDate)
                      : "";
                    return (
                      <div key={item.id} style={{
                        padding: "12px 14px", borderRadius: 10, marginBottom: 8,
                        border: `1px solid ${badge.border}`,
                        background: badge.bg,
                        transition: "transform 0.1s ease",
                      }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start", gap: 8 }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                              <span style={{ fontSize: 12 }}>{badge.icon}</span>
                              <span style={{
                                fontSize: 10, fontWeight: 800, padding: "2px 7px", borderRadius: 4,
                                background: badge.bg, color: badge.text, textTransform: "uppercase",
                                letterSpacing: "0.03em",
                                border: `1px solid ${badge.border}`,
                              }}>
                                {badge.label}
                              </span>
                              {item._source === "timeoff" && (
                                <span style={{
                                  fontSize: 10, fontWeight: 700, padding: "2px 7px", borderRadius: 4,
                                  background: item._raw.status === "APPROVED" ? "var(--admin-success-bg)" : "var(--admin-warning-bg)",
                                  color: item._raw.status === "APPROVED" ? "var(--admin-success-text)" : "var(--admin-warning-text)",
                                }}>
                                  {item._raw.status}
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: 14, fontWeight: 700, color: "var(--admin-text)", lineHeight: 1.3 }}>
                              {item.label}
                            </div>
                          </div>
                          {canManage && (item._source === "event" || item._source === "shift") && (
                            <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                              <button type="button"
                                onClick={() => (item._source === "shift" ? startEditShift(item._raw) : startEdit(item._raw))}
                                style={{
                                  fontSize: 11, padding: "4px 10px",
                                  background: "var(--admin-bg)", color: "var(--admin-accent-text)",
                                  border: "1px solid var(--admin-border)", borderRadius: 6,
                                  cursor: "pointer", fontWeight: 700,
                                }}>
                                Edit
                              </button>
                              <button type="button" onClick={() => setDeleteTarget({ id: item.id, source: item._source })}
                                style={{
                                  fontSize: 11, padding: "4px 10px",
                                  background: "var(--admin-bg)", color: "var(--admin-danger-accent-text)",
                                  border: "1px solid var(--admin-border)", borderRadius: 6,
                                  cursor: "pointer", fontWeight: 700,
                                }}>
                                Del
                              </button>
                            </div>
                          )}
                        </div>
                        {item._source === "event" && (item._raw?.roles || []).length > 0 && (
                          <div style={{ fontSize: 12, color: "var(--admin-text-muted)", marginTop: 6 }}>
                            <span style={{ fontWeight: 600 }}>For:</span> {eventRolesLabel(item._raw.roles)}
                          </div>
                        )}
                        {item._source === "event" && !item._raw?.allDay && (
                          <div style={{ fontSize: 12, color: "var(--admin-text-muted)", marginTop: 6 }}>
                            <span style={{ fontWeight: 600 }}>Time:</span> {formatDateTimeRange(item._raw.startDate, item._raw.endDate)}
                          </div>
                        )}
                        {item._raw?.description && (
                          <div style={{ fontSize: 12, color: "var(--admin-text-muted)", marginTop: 6, lineHeight: 1.4 }}>
                            {item._raw.description}
                          </div>
                        )}
                        {item._source === "shift" && (
                          <div style={{ fontSize: 12, color: "var(--admin-text-muted)", marginTop: 6, display: "flex", alignItems: "center", gap: 4 }}>
                            <span style={{ fontWeight: 600 }}>Position:</span> {item._raw.position}{item._raw.notes ? ` \u2022 ${item._raw.notes}` : ""}
                          </div>
                        )}
                        {item._source === "timeoff" && timeRange && (
                          <div style={{ fontSize: 12, color: "var(--admin-text-muted)", marginTop: 6, display: "flex", alignItems: "center", gap: 4 }}>
                            <span style={{ fontWeight: 600 }}>Time:</span> {timeRange}
                          </div>
                        )}
                        {item._source === "timeoff" && item._raw.reason && (
                          <div style={{ fontSize: 12, color: "var(--admin-text-muted)", marginTop: 6, lineHeight: 1.4 }}>
                            {item._raw.reason}
                          </div>
                        )}
                        {item._source === "studentBirthday" && (
                          <div style={{ fontSize: 12, color: "var(--admin-text-muted)", marginTop: 6 }}>
                            <span style={{ fontWeight: 600 }}>Turning:</span> {item._raw.age}{item._raw.classRoom?.name ? ` \u2022 ${item._raw.classRoom.name}` : ""}
                          </div>
                        )}
                        {item._source === "birthday" && Number.isFinite(item._raw?.age) && (
                          <div style={{ fontSize: 12, color: "var(--admin-text-muted)", marginTop: 6, display: "flex", alignItems: "center", gap: 4 }}>
                            <span style={{ fontWeight: 600 }}>Turning:</span> {item._raw.age}
                          </div>
                        )}
                        {item._source === "timeoff" && item._raw.coverageName && (
                          <div style={{ fontSize: 12, color: "var(--admin-text-muted)", marginTop: 6, display: "flex", alignItems: "center", gap: 4 }}>
                            <span style={{ fontWeight: 600 }}>Coverage:</span> {item._raw.coverageName}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div style={{
            textAlign: "center", padding: "60px 20px",
            background: "var(--admin-bg)", border: "1px solid var(--admin-border)",
            borderRadius: 14,
          }}>
            <div style={{ fontSize: 48, marginBottom: 12, opacity: 0.3 }}>{"\ud83d\udcc5"}</div>
            <div style={{ fontSize: 16, fontWeight: 700, color: "var(--admin-text-secondary)", marginBottom: 6 }}>
              Select a center to view the calendar
            </div>
            <div style={{ fontSize: 13, color: "var(--admin-text-faint)" }}>
              Choose a center from the dropdown above to get started
            </div>
          </div>
        )}
      </div>

      {/* CSS animations */}
      <style jsx global>{`
        @keyframes slideIn {
          from { opacity: 0; transform: translateX(8px); }
          to { opacity: 1; transform: translateX(0); }
        }
        @keyframes slideUp {
          from { opacity: 0; transform: translateY(12px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes fadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        @keyframes spin {
          to { transform: rotate(360deg); }
        }
        @media (max-width: 960px) {
          .admin-calendar-grid {
            grid-template-columns: 1fr !important;
          }
          .admin-calendar-daypanel {
            position: static !important;
          }
        }
      `}</style>

      <ConfirmDialog
        open={!!deleteTarget}
        title={deleteTarget?.source === "shift" ? "Delete Shift" : "Delete Event"}
        message={deleteTarget?.source === "shift"
          ? "Are you sure you want to delete this shift? This action cannot be undone."
          : "Are you sure you want to delete this event? This action cannot be undone."}
        confirmLabel="Delete"
        variant="danger"
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </Layout>
  );
}
