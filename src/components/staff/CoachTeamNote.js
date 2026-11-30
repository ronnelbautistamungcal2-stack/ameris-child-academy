import { useSession } from "next-auth/react";

/**
 * A coach sees only their Coaching Team on staff pages (client sheet
 * 10-29 (13), row 6); says so, and where the team is set.
 */
export default function CoachTeamNote() {
  const { data: session } = useSession();
  if (session?.user?.role !== "COACH") return null;
  return (
    <p className="rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-sm text-[#0b2a5b] dark:border-gray-700 dark:bg-gray-800 dark:text-blue-100">
      Only the staff on your Coaching Team show here. An admin adds them under Staff Positions &gt; Coaching Team.
    </p>
  );
}
