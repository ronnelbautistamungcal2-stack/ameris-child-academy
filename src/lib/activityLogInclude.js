// What an activity log carries back to the browser: the few child and
// "logged by" fields the pages show. The full rows made the center's list
// pass 4 MB on production and sent the logger's password hash along.
export const ACTIVITY_LOG_INCLUDE = {
  child: { select: { id: true, firstName: true, lastName: true, classRoomId: true, centerId: true } },
  recordedBy: { select: { id: true, name: true, email: true, role: true } },
};
