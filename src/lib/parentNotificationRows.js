// Shared by the settings page and the server (no server imports here).

// Parent notification settings (client sheet 10-29 (15), row 34). Messages
// and Progress Updates keep their NotificationPreference rows; the Daily Log
// topics live on User.notificationTopics. New Bill and Form Renewals always
// notify and can't be turned off.
//
// Defaults are my guess: the frequent logs (activities, photos, naps, meals,
// diapers) start off so parents aren't flooded after this ships; the rest
// start on.

export const PARENT_NOTIFICATION_ROWS = [
  { key: "MESSAGE", label: "Messages", pref: "MESSAGE" },
  { key: "activities", label: "Activities", topic: true, default: false },
  { key: "PROGRESS_UPDATE", label: "Progress Updates", pref: "PROGRESS_UPDATE" },
  { key: "photos", label: "Photos", topic: true, default: false },
  { key: "naps", label: "Naps", topic: true, default: false },
  { key: "meals", label: "Meals & Bottles", topic: true, default: false },
  { key: "diapers", label: "Diaper Changes / Toileting", topic: true, default: false },
  { key: "incident", label: "Incident", topic: true, default: true },
  { key: "courseCorrection", label: "Course Correction", topic: true, default: true },
  { key: "characterHighlight", label: "Character Highlight", topic: true, default: true },
  { key: "ipp", label: "IPP", topic: true, default: true },
  { key: "citizenship", label: "Citizenship", topic: true, default: true },
  { key: "newBill", label: "New Bill", locked: true },
  { key: "FORM_RENEWAL", label: "New Form Renewals", locked: true },
];

export const TOPIC_KEYS = PARENT_NOTIFICATION_ROWS.filter((r) => r.topic).map((r) => r.key);

/** The parent's topics with defaults filled in: { naps: true|false, ... }. */
export function resolveTopics(saved) {
  const own = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  return Object.fromEntries(
    PARENT_NOTIFICATION_ROWS.filter((r) => r.topic).map((r) => [r.key, typeof own[r.key] === "boolean" ? own[r.key] : r.default]),
  );
}

/** The topic a Daily Log entry belongs to, or null. */
export function topicForActivity(activity) {
  const details = activity?.details && typeof activity.details === "object" ? activity.details : {};
  switch (activity?.type) {
    case "NAP":
      return "naps";
    case "MEAL":
    case "SNACK":
    case "BOTTLE":
      return "meals";
    case "DIAPER_CHANGE":
    case "TOILETING":
      return "diapers";
    case "INCIDENT":
      return "incident";
    case "BEHAVIOR":
      return details.ipp ? "ipp" : "courseCorrection";
    case "IPP":
      return "ipp";
    case "CHARACTER_HIGHLIGHT":
      return "characterHighlight";
    case "OTHER":
      return "citizenship";
    case "ACTIVITY":
    case "TASK_CHECKLIST":
      return "activities";
    default:
      return null;
  }
}
