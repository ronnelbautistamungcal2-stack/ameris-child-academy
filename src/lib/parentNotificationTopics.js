import { getLinkedParentIds, linkedParentAccountsInclude } from "@/lib/child-parent-links";
import { resolveTopics, topicForActivity } from "@/lib/parentNotificationRows";
import prisma from "@/lib/prisma";
import { emitNotification } from "@/lib/socket";

export { PARENT_NOTIFICATION_ROWS, TOPIC_KEYS, resolveTopics, topicForActivity } from "@/lib/parentNotificationRows";

const TITLES = {
  naps: "Nap",
  meals: "Meal",
  diapers: "Diaper change / toileting",
  incident: "Incident report",
  courseCorrection: "Course Correction",
  ipp: "IPP update",
  characterHighlight: "Character Highlight",
  citizenship: "Citizenship grade",
  activities: "Activity",
};

/**
 * Tell the child's parents about a new Daily Log entry, for each parent who
 * has its topic on (or Photos on, when it has photos). The notification
 * reaches the bell and, with alerts on, the phone or browser.
 */
export async function notifyParentsOfActivity(childId, activity) {
  const topic = topicForActivity(activity);
  const hasPhotos = Array.isArray(activity?.details?.media) && activity.details.media.length > 0;
  if (!topic && !hasPhotos) return 0;
  const child = await prisma.child.findUnique({
    where: { id: childId },
    select: { id: true, firstName: true, parentId: true, ...linkedParentAccountsInclude },
  });
  const parentIds = child ? getLinkedParentIds(child) : [];
  if (!parentIds.length) return 0;
  const parents = await prisma.user.findMany({ where: { id: { in: parentIds }, disabled: false }, select: { id: true, notificationTopics: true } });
  const name = child.firstName || "your child";
  const rows = [];
  for (const parent of parents) {
    const topics = resolveTopics(parent.notificationTopics);
    const wantsTopic = topic && topics[topic];
    const wantsPhotos = hasPhotos && topics.photos;
    if (!wantsTopic && !wantsPhotos) continue;
    const what = wantsTopic ? TITLES[topic] : "New photos";
    rows.push({
      recipientId: parent.id,
      type: "ACTIVITY_UPDATE",
      title: `${what} for ${name}`,
      body: wantsTopic && hasPhotos && topics.photos ? "New entry with photos on the Daily Log." : "New entry on the Daily Log.",
      link: `/parent/children/${child.id}`,
      metadata: { activityId: activity.id, childId: child.id, topic: wantsTopic ? topic : "photos" },
    });
  }
  for (const data of rows) {
    const created = await prisma.notification.create({ data }).catch(() => null);
    if (created) emitNotification(created.recipientId, created);
  }
  return rows.length;
}
