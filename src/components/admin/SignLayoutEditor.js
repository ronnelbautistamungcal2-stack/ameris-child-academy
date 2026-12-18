import PdfPages, { FIELD_STYLE, boxStyle, renderPagesForDetection } from "@/components/forms/PdfPages";
import { PROFILE_FIELDS } from "@/lib/formCertification";
import { useEffect, useRef, useState } from "react";

// Admin: place the boxes parents fill and sign on the form's PDF (plan
// 2026-12-02). Pick a box type, click the page to drop it, drag to move, drag
// the corner to resize. Positions are saved as fractions of the page.
// "Find boxes with AI" suggests the boxes from the blank form, and a text box
// can be filled from the child's profile (form autofill).

const DEFAULT_SIZE = {
  SIGNATURE: { w: 0.3, h: 0.05 },
  INITIALS: { w: 0.09, h: 0.04 },
  DATE: { w: 0.16, h: 0.03 },
  TEXT: { w: 0.3, h: 0.03 },
  CHECKBOX: { w: 0.025, h: 0.019 },
};
const KINDS = Object.keys(DEFAULT_SIZE);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const newId = () => `f${Math.random().toString(36).slice(2, 10)}`;
const PROFILE_LABEL = Object.fromEntries(PROFILE_FIELDS.map((f) => [f.key, f.label]));

export default function SignLayoutEditor({ pdfUrl, layout, signersRequired, onSave, onClose }) {
  const [fields, setFields] = useState(() => (layout?.fields || []).map((f) => ({ ...f })));
  const [signers, setSigners] = useState(signersRequired === 2 ? 2 : 1);
  const [tool, setTool] = useState("SIGNATURE");
  const [signer, setSigner] = useState(1);
  const [selected, setSelected] = useState("");
  const drag = useRef(null);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiNote, setAiNote] = useState({ tone: "", text: "" });

  useEffect(() => {
    fetch("/api/v1/forms/detect-fields", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((d) => setAiEnabled(Boolean(d?.enabled)))
      .catch(() => setAiEnabled(false));
  }, []);

  async function findWithAi() {
    if (fields.length && !window.confirm("Replace the boxes on this form with the AI's suggestions?")) return;
    setAiBusy(true);
    setAiNote({ tone: "", text: "Reading the form… this can take a minute." });
    try {
      const { pages, totalPages } = await renderPagesForDetection(pdfUrl);
      const res = await fetch("/api/v1/forms/detect-fields", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pages }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "The AI couldn't read this form. Place the boxes by hand.");
      const found = data.layout?.fields || [];
      setFields(found.map((f) => ({ ...f })));
      setSigners(data.signersRequired === 2 ? 2 : 1);
      setSelected("");
      const skipped = totalPages > pages.length ? ` Only the first ${pages.length} of ${totalPages} pages were read; add boxes on the rest by hand.` : "";
      setAiNote(
        found.length
          ? { tone: "ok", text: `The AI suggested ${found.length} box${found.length === 1 ? "" : "es"}. Check each one: move, resize or delete as needed, and check which boxes fill from the profile. Then save.${skipped}` }
          : { tone: "warn", text: `The AI didn't find any boxes for parents. Place them by hand.${skipped}` },
      );
    } catch (error) {
      setAiNote({ tone: "warn", text: error?.message || "The AI couldn't read this form. Place the boxes by hand." });
    } finally {
      setAiBusy(false);
    }
  }

  const sel = fields.find((f) => f.id === selected);
  const patch = (id, change) => setFields((all) => all.map((f) => (f.id === id ? { ...f, ...change } : f)));

  function place(page, event) {
    if (drag.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const size = DEFAULT_SIZE[tool];
    const x = clamp((event.clientX - rect.left) / rect.width - size.w / 2, 0, 1 - size.w);
    const y = clamp((event.clientY - rect.top) / rect.height - size.h / 2, 0, 1 - size.h);
    const field = { id: newId(), page, x, y, ...size, kind: tool, label: tool === "TEXT" ? "" : FIELD_STYLE[tool].label, required: tool !== "CHECKBOX", signer: signers === 2 ? signer : 1 };
    setFields((all) => [...all, field]);
    setSelected(field.id);
  }

  function startDrag(event, field, mode) {
    event.stopPropagation();
    event.preventDefault();
    const pageEl = event.currentTarget.closest("[data-pdf-page]");
    const rect = pageEl.getBoundingClientRect();
    drag.current = { id: field.id, mode, rect, startX: event.clientX, startY: event.clientY, orig: { ...field }, moved: false };
    setSelected(field.id);
    const move = (e) => {
      const d = drag.current;
      if (!d) return;
      const dx = (e.clientX - d.startX) / d.rect.width;
      const dy = (e.clientY - d.startY) / d.rect.height;
      if (Math.abs(dx) + Math.abs(dy) > 0.002) d.moved = true;
      if (d.mode === "move") patch(d.id, { x: clamp(d.orig.x + dx, 0, 1 - d.orig.w), y: clamp(d.orig.y + dy, 0, 1 - d.orig.h) });
      else patch(d.id, { w: clamp(d.orig.w + dx, 0.015, 1 - d.orig.x), h: clamp(d.orig.h + dy, 0.012, 1 - d.orig.y) });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      // Let the click that ends a drag pass without dropping a new box.
      setTimeout(() => {
        drag.current = null;
      }, 0);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function changeSigners(n) {
    setSigners(n);
    if (n === 1) {
      setSigner(1);
      setFields((all) => all.map((f) => ({ ...f, signer: 1 })));
    }
  }

  const missing = [1, ...(signers === 2 ? [2] : [])].filter((n) => !fields.some((f) => f.kind === "SIGNATURE" && (f.signer || 1) === n));

  return (
    <div role="dialog" aria-modal="true" aria-label="Set up e-signature" style={{ position: "fixed", inset: 0, zIndex: 60, background: "rgba(15,23,42,0.55)", display: "flex", alignItems: "stretch", justifyContent: "center", padding: 16 }}>
      <div style={{ background: "var(--admin-surface, #fff)", borderRadius: 14, width: "100%", maxWidth: 1180, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 18px", borderBottom: "1px solid #e5e7eb", flexWrap: "wrap" }}>
          <strong style={{ fontSize: 16, flex: 1 }}>Set up e-signature</strong>
          <button type="button" onClick={onClose} style={btn("#fff", "#374151", "#d1d5db")}>Cancel</button>
          <button type="button" disabled={missing.length > 0} title={missing.length ? "Add a signature box for each signer" : ""} onClick={() => onSave({ layout: fields.length ? { fields } : null, signersRequired: signers })} style={btn("#1d4ed8", "#fff", "#1d4ed8", missing.length > 0)}>
            Save boxes
          </button>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "260px 1fr", minHeight: 0, flex: 1 }}>
          <aside style={{ borderRight: "1px solid #e5e7eb", padding: 16, overflowY: "auto", fontSize: 13, display: "grid", gap: 16, alignContent: "start" }}>
            {aiEnabled ? (
              <section>
                <button type="button" onClick={findWithAi} disabled={aiBusy} style={{ ...btn("#0f766e", "#fff", "#0f766e", aiBusy), width: "100%" }}>
                  {aiBusy ? "Reading the form…" : "Find boxes with AI"}
                </button>
                <p style={{ color: "#6b7280", marginTop: 6 }}>Only this blank form is sent to the AI, never a child&apos;s or family&apos;s information.</p>
                {aiNote.text ? <p role="status" style={{ marginTop: 6, color: aiNote.tone === "warn" ? "#b45309" : aiNote.tone === "ok" ? "#047857" : "#374151" }}>{aiNote.text}</p> : null}
              </section>
            ) : null}
            <section>
              <div style={label}>Who signs</div>
              <label style={radio}><input type="radio" checked={signers === 1} onChange={() => changeSigners(1)} /> One parent</label>
              <label style={radio}><input type="radio" checked={signers === 2} onChange={() => changeSigners(2)} /> Both parents</label>
            </section>
            <section>
              <div style={label}>Add a box</div>
              <div style={{ display: "grid", gap: 6 }}>
                {KINDS.map((k) => (
                  <button key={k} type="button" aria-pressed={tool === k} onClick={() => setTool(k)} style={{ ...btn(tool === k ? FIELD_STYLE[k].color : "#fff", tool === k ? "#fff" : "#111827", FIELD_STYLE[k].color), textAlign: "left" }}>
                    {FIELD_STYLE[k].label}
                  </button>
                ))}
              </div>
              {signers === 2 ? (
                <div style={{ marginTop: 10 }}>
                  <div style={label}>For</div>
                  <label style={radio}><input type="radio" checked={signer === 1} onChange={() => setSigner(1)} /> Parent 1</label>
                  <label style={radio}><input type="radio" checked={signer === 2} onChange={() => setSigner(2)} /> Parent 2</label>
                </div>
              ) : null}
              <p style={{ color: "#6b7280", marginTop: 8 }}>Click the page where the box goes. Drag a box to move it; drag its corner to resize. Dates fill in by themselves when the parent signs. A text box can start with a detail from the child&apos;s profile; the parent can still change it.</p>
            </section>
            {sel ? (
              <section style={{ borderTop: "1px solid #e5e7eb", paddingTop: 12, display: "grid", gap: 8 }}>
                <div style={label}>Selected: {FIELD_STYLE[sel.kind].label}</div>
                <label>
                  Label shown to parents
                  <input value={sel.label || ""} maxLength={80} onChange={(e) => patch(sel.id, { label: e.target.value })} aria-label="Box label" style={input} />
                </label>
                {sel.kind === "TEXT" ? (
                  <label>
                    Fill from the child&apos;s profile
                    <select value={sel.source || ""} onChange={(e) => patch(sel.id, { source: e.target.value || undefined })} aria-label="Fill from the child's profile" style={input}>
                      <option value="">Nothing: the parent types it</option>
                      {PROFILE_FIELDS.map((f) => (
                        <option key={f.key} value={f.key}>{f.label}</option>
                      ))}
                    </select>
                  </label>
                ) : null}
                {sel.kind === "TEXT" || sel.kind === "CHECKBOX" ? (
                  <label style={radio}><input type="checkbox" checked={!!sel.required} onChange={(e) => patch(sel.id, { required: e.target.checked })} /> Required</label>
                ) : null}
                {signers === 2 ? (
                  <label>
                    Filled by
                    <select value={sel.signer || 1} onChange={(e) => patch(sel.id, { signer: Number(e.target.value) })} aria-label="Filled by" style={input}>
                      <option value={1}>Parent 1</option>
                      <option value={2}>Parent 2</option>
                    </select>
                  </label>
                ) : null}
                <button type="button" onClick={() => { setFields((all) => all.filter((f) => f.id !== sel.id)); setSelected(""); }} style={btn("#fff", "#b91c1c", "#fca5a5")}>
                  Delete box
                </button>
              </section>
            ) : null}
            <section style={{ color: "#374151" }}>
              <div style={label}>Boxes ({fields.length})</div>
              {missing.length ? <p style={{ color: "#b45309" }}>Add a signature box{signers === 2 ? ` for parent ${missing.join(" and ")}` : ""}.</p> : null}
              {fields.length ? (
                <button type="button" onClick={() => { if (window.confirm("Remove every box?")) { setFields([]); setSelected(""); } }} style={{ ...btn("#fff", "#6b7280", "#e5e7eb"), marginTop: 6 }}>
                  Remove all
                </button>
              ) : null}
            </section>
          </aside>
          <div style={{ overflowY: "auto", padding: 18, background: "#f3f4f6" }}>
            <PdfPages
              url={pdfUrl}
              renderOverlay={(page) => (
                <div onClick={(e) => place(page, e)} style={{ position: "absolute", inset: 0, cursor: "crosshair" }} data-testid={`sign-page-${page}`}>
                  {fields.filter((f) => f.page === page).map((f) => {
                    const color = FIELD_STYLE[f.kind].color;
                    return (
                      <div
                        key={f.id}
                        role="button"
                        aria-label={`${FIELD_STYLE[f.kind].label} box${signers === 2 ? ` for parent ${f.signer || 1}` : ""}`}
                        onPointerDown={(e) => startDrag(e, f, "move")}
                        onClick={(e) => e.stopPropagation()}
                        style={{ ...boxStyle(f), border: `2px solid ${color}`, background: `${color}22`, outline: selected === f.id ? `2px dashed ${color}` : "none", outlineOffset: 2, cursor: "move", fontSize: 10, color, fontWeight: 700, overflow: "hidden", whiteSpace: "nowrap", padding: "0 2px", touchAction: "none" }}
                      >
                        {f.kind === "CHECKBOX" ? "" : `${f.label || FIELD_STYLE[f.kind].label}${f.source ? ` ← ${PROFILE_LABEL[f.source] || "profile"}` : ""}${signers === 2 ? ` · P${f.signer || 1}` : ""}`}
                        <span onPointerDown={(e) => startDrag(e, f, "resize")} style={{ position: "absolute", right: -1, bottom: -1, width: 9, height: 9, background: color, cursor: "nwse-resize" }} />
                      </div>
                    );
                  })}
                </div>
              )}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

const label = { fontWeight: 700, fontSize: 12, textTransform: "uppercase", letterSpacing: 0.4, color: "#6b7280", marginBottom: 6 };
const radio = { display: "flex", alignItems: "center", gap: 6, marginBottom: 4 };
const input = { display: "block", width: "100%", marginTop: 4, padding: "6px 8px", border: "1px solid #d1d5db", borderRadius: 6, fontSize: 13 };
function btn(bg, fg, border, disabled = false) {
  return { background: bg, color: fg, border: `1px solid ${border}`, borderRadius: 8, padding: "7px 12px", fontWeight: 700, fontSize: 13, cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.5 : 1 };
}
