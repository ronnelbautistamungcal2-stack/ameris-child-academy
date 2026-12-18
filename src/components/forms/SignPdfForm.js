import PdfPages, { FIELD_STYLE, boxStyle } from "@/components/forms/PdfPages";
import { prefillSignBoxes } from "@/lib/formCertification";
import { useEffect, useRef, useState } from "react";

// Parent: fill your boxes on the center's PDF and adopt a signature (drawn or
// typed). value = { values: { [fieldId]: text | bool }, signature: { image, method } | null }.

const today = () => {
  const d = new Date();
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}/${d.getFullYear()}`;
};

export function localDateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** What's still missing before this signer can submit, or "". */
export function signingProblem(layout, order, value) {
  const mine = (layout?.fields || []).filter((f) => (f.signer || 1) === order);
  if (!value?.signature?.image) return "Add your signature, then click Use this signature.";
  for (const f of mine) {
    if (f.kind === "TEXT" && f.required && !String(value.values?.[f.id] || "").trim()) return `Fill in "${f.label || "the required box"}" on the form.`;
    if (f.kind === "CHECKBOX" && f.required && value.values?.[f.id] !== true) return `Check "${f.label || "the required box"}" on the form.`;
  }
  return "";
}

function SignaturePad({ defaultName, onAdopt, adopted }) {
  const [mode, setMode] = useState("DRAW");
  const [typed, setTyped] = useState(defaultName || "");
  const [hasInk, setHasInk] = useState(false);
  const canvasRef = useRef(null);
  const drawing = useRef(false);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    ctx.clearRect(0, 0, c.width, c.height);
    setHasInk(false);
  }, [mode]);

  const point = (e) => {
    const c = canvasRef.current;
    const r = c.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height];
  };
  const down = (e) => {
    e.preventDefault();
    drawing.current = true;
    canvasRef.current.setPointerCapture?.(e.pointerId);
    const ctx = canvasRef.current.getContext("2d");
    ctx.lineWidth = 3.2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#0b1f4d";
    ctx.beginPath();
    ctx.moveTo(...point(e));
  };
  const moveTo = (e) => {
    if (!drawing.current) return;
    const ctx = canvasRef.current.getContext("2d");
    ctx.lineTo(...point(e));
    ctx.stroke();
    setHasInk(true);
  };
  const up = () => {
    drawing.current = false;
  };

  function adopt() {
    let canvas = canvasRef.current;
    if (mode === "TYPE") {
      canvas = document.createElement("canvas");
      canvas.width = 600;
      canvas.height = 150;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#0b1f4d";
      let size = 72;
      const fontFor = (n) => `italic ${n}px "Brush Script MT", "Segoe Script", "Lucida Handwriting", cursive`;
      ctx.font = fontFor(size);
      while (size > 24 && ctx.measureText(typed.trim()).width > canvas.width - 20) ctx.font = fontFor((size -= 4));
      ctx.textBaseline = "middle";
      ctx.fillText(typed.trim(), 10, canvas.height / 2);
    }
    onAdopt({ image: trimmed(canvas), method: mode === "TYPE" ? "TYPED" : "DRAWN" });
  }

  const ready = mode === "TYPE" ? typed.trim().length > 1 : hasInk;
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-3 dark:border-gray-600 dark:bg-gray-900">
      <div className="mb-2 flex items-center gap-2">
        <span className="text-xs font-extrabold uppercase tracking-[0.16em] text-gray-500">Your signature</span>
        <div className="ml-auto inline-flex overflow-hidden rounded-lg border border-gray-300 text-xs font-bold dark:border-gray-600">
          {[["DRAW", "Draw"], ["TYPE", "Type"]].map(([k, label]) => (
            <button key={k} type="button" aria-pressed={mode === k} onClick={() => setMode(k)} className={`px-3 py-1 ${mode === k ? "bg-[#12386a] text-white" : "bg-white text-gray-700 dark:bg-gray-800 dark:text-gray-200"}`}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {mode === "DRAW" ? (
        <canvas
          ref={canvasRef}
          width={600}
          height={150}
          aria-label="Draw your signature"
          onPointerDown={down}
          onPointerMove={moveTo}
          onPointerUp={up}
          onPointerLeave={up}
          className="h-32 w-full cursor-crosshair rounded-lg border border-dashed border-gray-300 bg-gray-50"
          style={{ touchAction: "none" }}
        />
      ) : (
        <input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          aria-label="Type your signature"
          placeholder="Type your full name"
          className="h-32 w-full rounded-lg border border-dashed border-gray-300 bg-gray-50 px-4 text-4xl italic text-[#0b1f4d]"
          style={{ fontFamily: '"Brush Script MT", "Segoe Script", "Lucida Handwriting", cursive' }}
        />
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {mode === "DRAW" ? (
          <button type="button" onClick={() => { clearCanvas(canvasRef.current); setHasInk(false); }} className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-bold text-gray-700 dark:border-gray-600 dark:text-gray-200">
            Clear
          </button>
        ) : null}
        <button type="button" disabled={!ready} onClick={adopt} className="rounded-lg bg-[#12386a] px-3 py-1.5 text-xs font-extrabold text-white disabled:opacity-50">
          Use this signature
        </button>
        {adopted ? <span className="text-xs font-bold text-green-700">✓ Signature added to the form</span> : <span className="text-xs text-gray-500">It goes in every signature and initials box marked for you.</span>}
      </div>
    </div>
  );
}

function clearCanvas(canvas) {
  if (canvas) canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
}

/** The signature cropped to its ink, as a PNG data URL. */
function trimmed(canvas) {
  const ctx = canvas.getContext("2d");
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  let [minX, minY, maxX, maxY] = [width, height, -1, -1];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] > 10) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return canvas.toDataURL("image/png");
  const pad = 6;
  const out = document.createElement("canvas");
  out.width = Math.min(width, maxX - minX + pad * 2);
  out.height = Math.min(height, maxY - minY + pad * 2);
  out.getContext("2d").drawImage(canvas, Math.max(0, minX - pad), Math.max(0, minY - pad), out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

export default function SignPdfForm({ pdfUrl, layout, signerOrder = 1, signersRequired = 1, defaultName, profile, value, onChange }) {
  const values = value?.values || {};
  const signature = value?.signature || null;
  const setValue = (id, v) => onChange({ ...value, values: { ...values, [id]: v } });

  // Autofill: boxes the center linked to the child's profile start filled in;
  // the parent can change them. Only empty boxes are filled.
  const mine = (layout?.fields || []).filter((f) => (f.signer || 1) === signerOrder);
  const filled = profile ? prefillSignBoxes(mine, profile) : {};
  const fillKey = JSON.stringify(filled);
  const valueRef = useRef(value);
  valueRef.current = value;
  useEffect(() => {
    const add = JSON.parse(fillKey);
    const current = valueRef.current?.values || {};
    const missing = Object.entries(add).filter(([id]) => current[id] === undefined || current[id] === "");
    if (missing.length) onChange({ ...valueRef.current, values: { ...current, ...Object.fromEntries(missing) } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillKey]);
  const fromProfile = Object.keys(filled).length > 0;

  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-700 dark:text-gray-300">
        Fill in the highlighted boxes on the form below and add your signature. The date fills in by itself.
        {signersRequired === 2 ? (signerOrder === 1 ? " Both parents sign this form: the other parent signs after you." : " The other parent has already signed.") : ""}
        {fromProfile ? " Some boxes are filled in from your child's profile. Check them and fix anything that's wrong." : ""}
      </p>
      <SignaturePad defaultName={defaultName} adopted={Boolean(signature)} onAdopt={(sig) => onChange({ ...value, signature: sig })} />
      <div className="rounded-xl bg-gray-100 p-2 dark:bg-gray-900">
        <PdfPages
          url={pdfUrl}
          maxWidth={620}
          renderOverlay={(page) =>
            (layout?.fields || [])
              .filter((f) => f.page === page)
              .map((f) => {
                const mine = (f.signer || 1) === signerOrder;
                const color = FIELD_STYLE[f.kind].color;
                const style = { ...boxStyle(f), border: `1.5px solid ${mine ? color : "#9ca3af"}`, background: mine ? `${color}14` : "rgba(156,163,175,0.15)", display: "flex", alignItems: "center", overflow: "hidden" };
                if (!mine) return <div key={f.id} style={style} title="The other parent fills this box" />;
                if (f.kind === "SIGNATURE" || f.kind === "INITIALS") {
                  return (
                    <div key={f.id} style={style} aria-label={f.label || FIELD_STYLE[f.kind].label}>
                      {signature ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={signature.image} alt="Your signature" style={{ maxWidth: "100%", maxHeight: "100%" }} />
                      ) : (
                        <span style={{ fontSize: 10, fontWeight: 700, color, padding: "0 3px" }}>{f.kind === "INITIALS" ? "Initials" : "Sign here"}</span>
                      )}
                    </div>
                  );
                }
                if (f.kind === "DATE") return <div key={f.id} style={{ ...style, background: "rgba(255,255,255,0.94)", fontSize: 11, padding: "0 3px", color: "#0b1f4d" }}>{today()}</div>;
                if (f.kind === "CHECKBOX") {
                  return (
                    <label key={f.id} style={{ ...style, justifyContent: "center", cursor: "pointer" }}>
                      <input type="checkbox" checked={values[f.id] === true} onChange={(e) => setValue(f.id, e.target.checked)} aria-label={f.label || "Checkbox"} style={{ width: "80%", height: "80%", margin: 0 }} />
                    </label>
                  );
                }
                return (
                  <input
                    key={f.id}
                    value={values[f.id] || ""}
                    onChange={(e) => setValue(f.id, e.target.value)}
                    maxLength={200}
                    aria-label={f.label || "Text"}
                    placeholder={f.label || ""}
                    style={{ ...style, background: "rgba(255,255,255,0.94)", fontSize: 11, padding: "0 3px", color: "#0b1f4d", outline: "none" }}
                  />
                );
              })
          }
        />
      </div>
    </div>
  );
}
