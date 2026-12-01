import { useEffect } from "react";
import { useRouter } from "next/router";
import { useSession } from "next-auth/react";

// Portals whose every page belongs to one role. Their pages start loading data
// as soon as they mount, so with another active role (a role switch, a link
// or a sign-in that lands on the old portal) they got 403s before their
// layout redirected (production 11-30: /teacher/dashboard, /parent/children).
const PORTAL_ROLES = { "/teacher": "TEACHER", "/parent": "PARENT" };

export function portalRoleFor(pathname) {
  const path = String(pathname || "");
  const hit = Object.keys(PORTAL_ROLES).find((prefix) => path === prefix || path.startsWith(`${prefix}/`));
  return hit ? PORTAL_ROLES[hit] : null;
}

/** Mounts the page only for the portal's own role; anyone else goes to /dashboard. */
export default function PortalRoleGate({ role, children }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const wrongRole = status === "authenticated" && session?.user?.role !== role;

  useEffect(() => {
    if (wrongRole) router.replace("/dashboard");
  }, [wrongRole, router]);

  // Signed out: the page and its layout already send people to log in.
  if (status === "unauthenticated" || (status === "authenticated" && !wrongRole)) return children;
  return <div className="p-6 text-sm text-gray-600">{wrongRole ? "Redirecting..." : "Loading..."}</div>;
}
