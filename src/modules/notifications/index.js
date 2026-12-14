import { notImplemented } from "../not-implemented.js";

export function createNotificationsService() {
  return Object.freeze({
    getOrderNotificationStatus: () =>
      notImplemented("notifications", "getOrderNotificationStatus"),
  });
}
