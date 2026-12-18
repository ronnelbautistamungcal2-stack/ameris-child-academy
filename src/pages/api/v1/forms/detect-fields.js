import { getSession } from "@/lib/auth";
import { aiConfigured, detectFields, DetectionError, validatePages } from "@/lib/formFieldDetection";
import { rateLimit } from "@/lib/rate-limit";

// Form autofill: GET says whether the AI is set up; POST takes the blank
// form's page images (drawn in the admin's browser) and returns suggested
// e-signature boxes. Nothing is saved here: the admin checks and saves them.

export const config = { api: { bodyParser: { sizeLimit: "26mb" } } };

const limiter = rateLimit({ interval: 60 * 60_000, limit: 20, getKey: (req) => `detect-fields:${req.userId}` });

export default async function handler(req, res) {
  const session = await getSession(req, res);
  if (!session) return res.status(401).json({ error: "Unauthorized" });
  if (session.user.role !== "ADMIN") return res.status(403).json({ error: "Only admins can set up forms" });

  if (req.method === "GET") return res.status(200).json({ enabled: aiConfigured() });
  if (req.method !== "POST") {
    res.setHeader("Allow", ["GET", "POST"]);
    return res.status(405).end();
  }

  if (!aiConfigured()) return res.status(503).json({ error: "Finding boxes with AI isn't set up on this server." });
  req.userId = session.user.id;
  if (limiter.check(req).isLimited) return res.status(429).json({ error: "That's a lot of forms in one hour. Try again later or place the boxes by hand." });

  let pages;
  try {
    pages = validatePages(req.body?.pages);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }

  try {
    const { layout, signersRequired } = await detectFields(pages);
    return res.status(200).json({ layout, signersRequired, count: layout?.fields?.length || 0 });
  } catch (error) {
    if (error instanceof DetectionError) return res.status(error.status).json({ error: error.message });
    console.error("Form field detection:", error);
    return res.status(500).json({ error: "Something went wrong. Place the boxes by hand." });
  }
}
