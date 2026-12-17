import { useEffect, useRef, useState } from "react";

// Draws each page of a PDF (pdf.js, same setup as the protected lesson viewer)
// and lets the caller lay boxes over a page: renderOverlay(pageNumber, size)
// is drawn on top of each page, in a box the same size as the page image.

let pdfjsPromise = null;
function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf");
      if (!pdfjs.GlobalWorkerOptions.workerPort) {
        pdfjs.GlobalWorkerOptions.workerPort = new Worker(new URL("pdfjs-dist/legacy/build/pdf.worker.min.js", import.meta.url));
      }
      return pdfjs;
    })();
  }
  return pdfjsPromise;
}

export default function PdfPages({ url, renderOverlay, maxWidth = 820, onLoaded }) {
  const [pages, setPages] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    setPages([]);
    (async () => {
      try {
        const res = await fetch(url, { credentials: "same-origin" });
        if (!res.ok) throw new Error("The PDF couldn't be opened.");
        const data = new Uint8Array(await res.arrayBuffer());
        const pdfjs = await loadPdfJs();
        const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
        const out = [];
        for (let n = 1; n <= doc.numPages; n += 1) {
          const page = await doc.getPage(n);
          const base = page.getViewport({ scale: 1 });
          const scale = Math.min(2, (maxWidth / base.width) * (window.devicePixelRatio || 1));
          const viewport = page.getViewport({ scale });
          const canvas = document.createElement("canvas");
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
          out.push({ number: n, src: canvas.toDataURL("image/png"), ratio: base.height / base.width });
          if (cancelled) return;
        }
        if (!cancelled) {
          setPages(out);
          onLoadedRef.current?.(out.length);
        }
      } catch (e) {
        if (!cancelled) setError(e?.message || "The PDF couldn't be opened.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url, maxWidth]);

  if (error) return <p style={{ color: "#b91c1c", fontSize: 14 }}>{error}</p>;
  if (loading) return <p style={{ color: "#6b7280", fontSize: 14 }}>Loading the form…</p>;
  return (
    <div style={{ display: "grid", gap: 16, justifyItems: "center" }}>
      {pages.map((p) => (
        <div key={p.number} style={{ width: "100%", maxWidth }}>
          <div style={{ fontSize: 12, color: "#6b7280", marginBottom: 4 }}>
            Page {p.number} of {pages.length}
          </div>
          <div data-pdf-page={p.number} style={{ position: "relative", width: "100%", paddingTop: `${p.ratio * 100}%`, boxShadow: "0 1px 4px rgba(0,0,0,0.25)", background: "#fff" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.src} alt={`Page ${p.number}`} draggable={false} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", userSelect: "none" }} />
            <div style={{ position: "absolute", inset: 0 }}>{renderOverlay?.(p.number)}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

export const FIELD_STYLE = {
  SIGNATURE: { label: "Signature", color: "#2563eb" },
  INITIALS: { label: "Initials", color: "#7c3aed" },
  DATE: { label: "Date", color: "#059669" },
  TEXT: { label: "Text", color: "#d97706" },
  CHECKBOX: { label: "Checkbox", color: "#db2777" },
};

/** Box position as CSS percentages of the page. */
export const boxStyle = (f) => ({
  position: "absolute",
  left: `${f.x * 100}%`,
  top: `${f.y * 100}%`,
  width: `${f.w * 100}%`,
  height: `${f.h * 100}%`,
});
