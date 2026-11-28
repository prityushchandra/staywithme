import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { notificationState, PushNotificationError, pushSubscriptionSchema, registerAdminPush, sendAdminPushTest } from "@/lib/admin-push";

const id = z.string().min(1).max(100);
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("subscribe"), subscription: pushSubscriptionSchema }).strict(),
  z.object({ action: z.literal("test"), id }).strict(),
  z.object({ action: z.literal("confirm-test"), id }).strict(),
  z.object({ action: z.literal("disable"), id }).strict(),
]);

export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.isAdmin || !session.user.id) return NextResponse.json({ error: "Admin access required." }, { status: 403 });
  const admin = await prisma.user.findFirst({ where: { id: session.user.id, isAdmin: true, suspended: false }, select: { id: true } });
  if (!admin) return NextResponse.json({ error: "Active admin access required." }, { status: 403 });
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid notification request." }, { status: 400 });
  const input = parsed.data;
  try {
    if (input.action === "subscribe") {
      return NextResponse.json({ subscription: notificationState(await registerAdminPush(admin.id, input.subscription)) });
    }
    if (input.action === "test") {
      return NextResponse.json({ accepted: true, subscription: notificationState(await sendAdminPushTest(admin.id, input.id)) });
    }
    if (input.action === "disable") {
      await prisma.adminPushSubscription.deleteMany({ where: { id: input.id, userId: admin.id } });
      return NextResponse.json({ ok: true });
    }
    const subscription = await prisma.adminPushSubscription.findFirst({ where: { id: input.id, userId: admin.id } });
    if (!subscription) throw new PushNotificationError("Notification subscription not found for this account.", 404);
    if (!subscription.lastTestSentAt) throw new PushNotificationError("Send and receive a test notification before enabling arrival reminders.", 400);
    const saved = await prisma.adminPushSubscription.update({
      where: { id: subscription.id, userId: admin.id }, data: { arrivalReminders: true, testConfirmedAt: new Date() },
    });
    return NextResponse.json({ subscription: notificationState(saved) });
  } catch (error) {
    if (error instanceof PushNotificationError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("[admin-notifications] request failed", error);
    return NextResponse.json({ error: "Could not update notifications. Please retry." }, { status: 500 });
  }
}
