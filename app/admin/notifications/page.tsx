import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { notificationState } from "@/lib/admin-push";
import { NotificationSettings } from "@/components/admin/notification-settings";

export const metadata = { title: "Admin - Notifications" };
export const dynamic = "force-dynamic";

export default async function AdminNotificationsPage() {
  const session = await auth();
  if (!session?.user?.isAdmin) redirect("/");
  const subscriptions = await prisma.adminPushSubscription.findMany({
    where: { userId: session.user.id },
    select: { id: true, endpoint: true, arrivalReminders: true, lastTestSentAt: true },
  });
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Notifications</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Get an alert at 11:00 AM IST on the day before each confirmed guest or manual booking arrives.
          Tap the alert to open its booking details. WhatsApp reminders are unchanged.
        </p>
      </div>
      <NotificationSettings
        publicKey={process.env.VAPID_PRIVATE_KEY ? process.env.VAPID_PUBLIC_KEY ?? null : null}
        devices={subscriptions.map(notificationState)}
      />
    </div>
  );
}
