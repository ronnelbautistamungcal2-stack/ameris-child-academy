import crypto from "crypto";
import { promises as fs } from "fs";
import path from "path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { PROFILE_KEYS } from "@/lib/formCertification";

// Parent e-signatures on a center's own PDF (plan 2026-12-02, built 2026-12-17).
// The admin places boxes on the attached PDF once (FormTemplate.signLayout);
// each parent fills their boxes and signs in the app; when every signer has
// signed, the server stamps the values and signatures onto the PDF, adds a
// signature certificate page and keeps the file in storage/signed-forms.

export const SIGNED_DIR = path.join(process.cwd(), "storage", "signed-forms");
const UPLOADS_DIR = path.join(process.cwd(), "public", "uploads");
const SIGNED_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$/;
const UPLOAD_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._ ()-]{0,200}\.pdf$/i;

export const FIELD_KINDS = ["SIGNATURE", "INITIALS", "DATE", "TEXT", "CHECKBOX"];
const MAX_FIELDS = 80;
const MAX_TEXT = 200;
const MAX_IMAGE_CHARS = 400_000; // PNG data URL, about 300 KB

export const ESIGN_CONSENT =
  "I agree to sign this document electronically. My electronic signature is the legal equivalent of my handwritten signature on this document.";

const clamp01 = (n) => Math.min(1, Math.max(0, n));
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : NaN);

/** The admin's boxes, cleaned up; null when there are none. */
export function normalizeSignLayout(input, signersRequired = 1) {
  const raw = Array.isArray(input?.fields) ? input.fields : Array.isArray(input) ? input : [];
  const signers = signersRequired === 2 ? 2 : 1;
  const fields = [];
  const seen = new Set();
  for (const f of raw.slice(0, MAX_FIELDS)) {
    const kind = String(f?.kind || "").toUpperCase();
    if (!FIELD_KINDS.includes(kind)) continue;
    const page = Math.floor(num(f.page));
    const [x, y, w, h] = [num(f.x), num(f.y), num(f.w), num(f.h)];
    if (!(page >= 1) || [x, y, w, h].some((n) => Number.isNaN(n))) continue;
    if (w <= 0.005 || h <= 0.005) continue;
    let id = String(f.id || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || crypto.randomUUID();
    while (seen.has(id)) id = crypto.randomUUID();
    seen.add(id);
    fields.push({
      id,
      page,
      x: clamp01(x),
      y: clamp01(y),
      w: Math.min(clamp01(w), 1 - clamp01(x)),
      h: Math.min(clamp01(h), 1 - clamp01(y)),
      kind,
      label: String(f.label || "").trim().slice(0, 80),
      // Signatures, initials and dates are always required.
      required: kind === "TEXT" || kind === "CHECKBOX" ? Boolean(f.required) : true,
      signer: signers === 2 && Number(f.signer) === 2 ? 2 : 1,
      // A text box can start with a detail from the child's profile (autofill).
      ...(kind === "TEXT" && PROFILE_KEYS.includes(f.source) ? { source: f.source } : {}),
    });
  }
  return fields.length ? { fields } : null;
}

export function normalizeSignersRequired(value) {
  return Number(value) === 2 ? 2 : 1;
}

export function isSignable(template) {
  return Boolean(template?.attachmentUrl && /\.pdf$/i.test(template.attachmentUrl) && template.signLayout?.fields?.length);
}

export function fieldsForSigner(layout, order) {
  return (layout?.fields || []).filter((f) => (f.signer || 1) === order);
}

/** The original PDF the template points at (an upload in public/uploads). */
export async function readTemplatePdf(template) {
  const url = String(template?.attachmentUrl || "");
  const name = decodeURIComponent(url.replace(/^\/uploads\//, ""));
  if (!url.startsWith("/uploads/") || !UPLOAD_NAME.test(name) || name.includes("..")) {
    throw Object.assign(new Error("This form's PDF can't be found. Ask the center to attach it again."), { status: 409 });
  }
  try {
    return await fs.readFile(path.join(UPLOADS_DIR, name));
  } catch {
    throw Object.assign(new Error("This form's PDF can't be found. Ask the center to attach it again."), { status: 409 });
  }
}

export const sha256 = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

/** "YYYY-MM-DD" from the signer's device when it's within a day of now, else today in UTC. */
export function signingDate(localDate, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(localDate || ""));
  if (m) {
    const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (Math.abs(t - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) <= 86_400_000) return `${m[1]}-${m[2]}-${m[3]}`;
  }
  return now.toISOString().slice(0, 10);
}

const usDate = (key) => {
  const [y, mo, d] = String(key).split("-");
  return `${mo}/${d}/${y}`;
};

/**
 * Checks one signer's input against their boxes. Returns { error } or
 * { values, image, method } with DATE boxes set to the signing date.
 */
export function validateSigning(layout, order, input, now = new Date()) {
  const fields = fieldsForSigner(layout, order);
  if (!fields.length) return { error: "There is nothing for you to sign on this form." };
  const image = String(input?.signature?.image || "");
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(image) || image.length > MAX_IMAGE_CHARS) {
    return { error: "Add your signature before submitting." };
  }
  const method = input?.signature?.method === "TYPED" ? "TYPED" : "DRAWN";
  const given = input?.values && typeof input.values === "object" ? input.values : {};
  const date = usDate(signingDate(input?.localDate, now));
  const values = {};
  for (const f of fields) {
    if (f.kind === "DATE") values[f.id] = date;
    else if (f.kind === "CHECKBOX") {
      values[f.id] = given[f.id] === true;
      if (f.required && !values[f.id]) return { error: `Check "${f.label || "the required box"}".` };
    } else if (f.kind === "TEXT") {
      values[f.id] = String(given[f.id] ?? "").trim().slice(0, MAX_TEXT);
      if (f.required && !values[f.id]) return { error: `Fill in "${f.label || "the required box"}".` };
    }
  }
  return { values, image, method };
}

/** Only characters the built-in PDF font can draw. */
function drawable(font, text) {
  let out = "";
  for (const ch of String(text || "")) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += "?";
    }
  }
  return out;
}

function fitText(font, text, maxWidth, size) {
  let t = drawable(font, text);
  while (t && font.widthOfTextAtSize(t, size) > maxWidth) t = t.slice(0, -1);
  return t;
}

function wrap(font, text, size, maxWidth) {
  const lines = [];
  for (const para of drawable(font, text).split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= maxWidth) line = next;
      else {
        if (line) lines.push(line);
        line = fitText(font, word, maxWidth, size);
      }
    }
    lines.push(line);
  }
  return lines;
}

const utc = (d) => `${new Date(d).toISOString().replace("T", " ").slice(0, 19)} UTC`;

/**
 * The signed PDF: every signer's values and signature in their boxes, then a
 * signature certificate page. signatures: [{ signerOrder, signedName,
 * signerEmail, method, image, values, ipAddress, userAgent, signedAt }].
 */
export async function stampSignedPdf({ source, layout, signatures, audit }) {
  const doc = await PDFDocument.load(source, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const pages = doc.getPages();
  const ink = rgb(0.05, 0.1, 0.3);
  const images = new Map();
  for (const s of signatures) images.set(s.signerOrder, await doc.embedPng(Buffer.from(s.image.split(",")[1], "base64")));

  for (const s of signatures) {
    for (const f of fieldsForSigner(layout, s.signerOrder)) {
      const page = pages[f.page - 1];
      if (!page) continue;
      const box = page.getCropBox ? page.getCropBox() : { x: 0, y: 0, ...page.getSize() };
      const bx = box.x + f.x * box.width;
      const bw = f.w * box.width;
      const bh = f.h * box.height;
      const by = box.y + box.height - f.y * box.height - bh;
      if (f.kind === "SIGNATURE" || f.kind === "INITIALS") {
        const img = images.get(s.signerOrder);
        const scale = Math.min(bw / img.width, bh / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        page.drawImage(img, { x: bx, y: by + (bh - h) / 2, width: w, height: h });
      } else if (f.kind === "CHECKBOX") {
        if (s.values?.[f.id]) {
          const size = Math.min(bh, bw) * 0.9;
          page.drawText("X", { x: bx + (bw - bold.widthOfTextAtSize("X", size)) / 2, y: by + (bh - size * 0.72) / 2, size, font: bold, color: ink });
        }
      } else {
        const size = Math.max(6, Math.min(12, bh * 0.7));
        const text = fitText(font, s.values?.[f.id] || "", bw - 2, size);
        page.drawText(text, { x: bx + 1, y: by + (bh - size * 0.72) / 2, size, font, color: ink });
      }
    }
  }

  // Signature certificate page.
  const page = doc.addPage([612, 792]);
  const left = 54;
  const width = 612 - left * 2;
  let y = 740;
  const line = (text, opts = {}) => {
    const size = opts.size || 10;
    for (const l of wrap(opts.bold ? bold : font, text, size, width)) {
      if (y < 60) return;
      page.drawText(l, { x: left, y, size, font: opts.bold ? bold : font, color: opts.color || rgb(0.1, 0.1, 0.1) });
      y -= size + 4;
    }
  };
  line("Signature Certificate", { size: 18, bold: true, color: ink });
  y -= 6;
  line(`Form: ${audit.formTitle}`, { bold: true });
  if (audit.centerName) line(`Center: ${audit.centerName}`);
  if (audit.childName) line(`Child: ${audit.childName}`);
  line(`Record ID: ${audit.submissionId}`);
  line(`Original document SHA-256: ${audit.sourceSha256}`, { size: 8 });
  y -= 8;
  for (const s of signatures) {
    line(`Signer ${s.signerOrder}: ${s.signedName} (${s.signerEmail})`, { bold: true, size: 11 });
    line(`Signed: ${utc(s.signedAt)}`);
    line(`Signature: ${s.method === "TYPED" ? "typed" : "drawn"} in the Ameris app`);
    if (s.ipAddress) line(`IP address: ${s.ipAddress}`);
    if (s.userAgent) line(`Device: ${s.userAgent}`, { size: 8 });
    const img = images.get(s.signerOrder);
    const scale = Math.min(180 / img.width, 50 / img.height);
    if (y > 120) {
      page.drawImage(img, { x: left, y: y - img.height * scale, width: img.width * scale, height: img.height * scale });
      y -= img.height * scale + 10;
    }
    y -= 6;
  }
  line("Each signer agreed:", { bold: true });
  line(`"${ESIGN_CONSENT}"`, { size: 9 });
  line(`"${audit.certification}"`, { size: 9 });
  y -= 6;
  line(`Certificate made ${utc(audit.completedAt)}. Ameris keeps the SHA-256 of this signed file, so any later change to it can be detected.`, { size: 8, color: rgb(0.35, 0.35, 0.35) });

  return Buffer.from(await doc.save());
}

export async function saveSignedPdf(buffer) {
  await fs.mkdir(SIGNED_DIR, { recursive: true });
  const name = `${crypto.randomUUID()}.pdf`;
  await fs.writeFile(path.join(SIGNED_DIR, name), buffer);
  return name;
}

export async function readSignedPdf(name) {
  if (!SIGNED_NAME.test(String(name || ""))) return null;
  try {
    return await fs.readFile(path.join(SIGNED_DIR, name));
  } catch {
    return null;
  }
}

export function requestIp(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return (fwd || req.headers["x-real-ip"] || req.socket?.remoteAddress || "").toString().slice(0, 64) || null;
}
