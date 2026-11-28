import { createHash } from "node:crypto";
import webPush from "web-push";
import type { AdminPushSubscription } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./db";

export class PushNotificationError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "PushNotificationError";
  }
}

function allowedEndpoint(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash &&
      (url.hostname === "web.push.apple.com" || url.hostname === "fcm.googleapis.com" ||
       url.hostname === "updates.push.services.mozilla.com" || url.hostname.endsWith(".notify.windows.com"));
  } catch { return false; }
}

const pushKey = (bytes: number) => z.string().max(128).regex(/^[A-Za-z0-9_-]+$/).refine(
  (value) => Buffer.from(value, "base64url").length === bytes, "Invalid notification key."
);

export const pushSubscriptionSchema = z.object({
  endpoint: z.string().max(4096).refine(allowedEndpoint, "Use a subscription from a supported browser push service."),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({ p256dh: pushKey(65), auth: pushKey(16) }).strict(),
}).strict();

export type AdminPushMessage = { title: string; body: string; url: string; tag: string };

export function pushConfiguration() {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) throw new PushNotificationError("Phone notifications are not configured yet.", 503);
  return { subject: "https://staywithme.co.in", publicKey, privateKey };
}

export function notificationState(subscription: Pick<AdminPushSubscription, "id" | "endpoint" | "arrivalReminders" | "lastTestSentAt">) {
  return {
    id: subscription.id, endpoint: subscription.endpoint, arrivalReminders: subscription.arrivalReminders,
    lastTestSentAt: subscription.lastTestSentAt?.toISOString() ?? null,
  };
}

export async function registerAdminPush(userId: string, subscription: z.infer<typeof pushSubscriptionSchema>) {
  pushConfiguration();
  return prisma.adminPushSubscription.upsert({
    where: { endpoint: subscription.endpoint },
    create: { userId, endpoint: subscription.endpoint, ...subscription.keys },
    update: { userId, ...subscription.keys, arrivalReminders: false, lastTestSentAt: null, testConfirmedAt: null },
  });
}

export async function deliverAdminPush(
  subscription: Pick<AdminPushSubscription, "endpoint" | "p256dh" | "auth">,
  message: AdminPushMessage,
  ttl: number,
) {
  const vapidDetails = pushConfiguration();
  try {
    await webPush.sendNotification({
      endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth },
    }, JSON.stringify(message), {
      vapidDetails, TTL: ttl, urgency: "high", timeout: 10_000,
      topic: createHash("sha256").update(message.tag).digest("base64url").slice(0, 32),
    });
  } catch (error) {
    const statusCode = error instanceof webPush.WebPushError ? error.statusCode : null;
    if (statusCode === 404 || statusCode === 410) {
      throw new PushNotificationError("This device subscription expired. Enable notifications again.", 410);
    }
    console.error("[admin-push] notification delivery failed", { statusCode, errorName: error instanceof Error ? error.name : "unknown" });
    throw new PushNotificationError("The push service could not accept this notification. Please retry.", 502);
  }
}

export async function sendAdminPushTest(userId: string, id: string) {
  const subscription = await prisma.adminPushSubscription.findFirst({ where: { id, userId } });
  if (!subscription) throw new PushNotificationError("Notification subscription not found for this account.", 404);
  const now = new Date();
  const claimed = await prisma.adminPushSubscription.updateMany({
    where: { id, userId, OR: [{ lastTestAttemptAt: null }, { lastTestAttemptAt: { lte: new Date(now.getTime() - 10_000) } }] },
    data: { lastTestAttemptAt: now },
  });
  if (!claimed.count) throw new PushNotificationError("Wait a few seconds before sending another test.", 429);
  try {
    await deliverAdminPush(subscription, {
      title: "StayWithMe test notification",
      body: "Open this alert, then confirm receipt to enable 11:00 AM IST arrival reminders.",
      url: "/admin/notifications", tag: "staywithme-notification-test",
    }, 300);
  } catch (error) {
    if (error instanceof PushNotificationError && error.status === 410) {
      await prisma.adminPushSubscription.deleteMany({ where: { id, userId } });
    }
    throw error;
  }
  return prisma.adminPushSubscription.update({ where: { id, userId }, data: { lastTestSentAt: new Date() } });
}
