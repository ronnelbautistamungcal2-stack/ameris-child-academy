import { getSession } from "@/lib/auth";
import { addSecondSignature } from "@/lib/formSigningFlow";

export const config = { api: { bodyParser: { sizeLimit: "1mb" } } };

/**
 * POST /api/v1/forms/submissions/:id/sign { signing, certification }
 * The other parent signs a form that needs both parents.
 */
export default async function handler(req, res) {
  const session = await getSession(req, res);
  if (!session) return res.status(401).json({ error: "Unauthorized" });
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).end();
  }
  const result = await addSecondSignature({
    req,
    user: session.user,
    submissionId: String(req.query.id),
    signing: req.body?.signing,
    certification: req.body?.certification,
  });
  return res.status(result.status).json(result.body);
}
