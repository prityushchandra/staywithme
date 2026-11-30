import { randomUUID } from "node:crypto";
import type { AdminPushSubscription, Prisma } from "@prisma/client";
import { prisma } from "./db";
import { todayInIndia } from "./pnl-compute";
import { deliverAdminPush, PushNotificationError } from "./admin-push";

const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const ARRIVAL_SELECT = {
  id: true, listingId: true, checkIn: true, guests: true,
  listing: { select: { title: true, flatNumber: true, block: true, checkInTime: true } },
} satisfies Prisma.BookingSelect;
type Arrival = Prisma.BookingGetPayload<{ select: typeof ARRIVAL_SELECT }> & { kind: "guest" | "manual" };
type DeliveryResult = "sent" | "skipped" | "expired" | "failed";

async function sendArrival(subscription: AdminPushSubscription, booking: Arrival, arrivalDate: Date, ttl: number): Promise<DeliveryResult> {
  const key = { subscriptionId: subscription.id, bookingKey: `${booking.kind}:${booking.id}`, arrivalDate };
  const claimId = randomUUID();
  try {
    await prisma.arrivalPushDelivery.createMany({ data: key, skipDuplicates: true });
    const claimed = await prisma.arrivalPushDelivery.updateMany({
      where: { ...key, sentAt: null, OR: [{ lockedUntil: null }, { lockedUntil: { lte: new Date() } }] },
      data: { claimId, lockedUntil: new Date(Date.now() + 120_000) },
    });
    if (!claimed.count) return "skipped";
    const flat = [booking.listing.flatNumber?.trim() || booking.listing.title, booking.listing.block?.trim()].filter(Boolean).join(", ");
    const time = booking.listing.checkInTime?.trim();
    const params = new URLSearchParams({
      flat: booking.listingId, from: arrivalDate.toISOString().slice(0, 10), to: arrivalDate.toISOString().slice(0, 10),
      source: booking.kind === "guest" ? "GUEST" : "MANUAL", status: "CONFIRMED",
    });
    await deliverAdminPush(subscription, {
      title: "Guest arrival tomorrow",
      body: `${flat.slice(0, 160)} | ${booking.guests} guest${booking.guests === 1 ? "" : "s"}${time ? ` | Check-in ${time.slice(0, 40)}` : ""}. Tap for booking details.`,
      url: `/admin/booking-search?${params}`, tag: `arrival-${key.bookingKey}-${arrivalDate.toISOString().slice(0, 10)}`,
    }, ttl);
    await prisma.arrivalPushDelivery.updateMany({ where: { ...key, claimId }, data: { sentAt: new Date(), claimId: null, lockedUntil: null } });
    return "sent";
  } catch (error) {
    if (error instanceof PushNotificationError && error.status === 410) {
      await prisma.adminPushSubscription.deleteMany({ where: { id: subscription.id } });
      return "expired";
    }
    await prisma.arrivalPushDelivery.updateMany({ where: { ...key, claimId }, data: { claimId: null, lockedUntil: null } });
    console.error("[arrival-push] reminder failed", { bookingKey: key.bookingKey, subscriptionId: subscription.id, errorName: error instanceof Error ? error.name : "unknown" });
    return "failed";
  }
}

export async function runArrivalReminders(now = new Date()) {
  const counts = { sent: 0, skipped: 0, expired: 0, failed: 0 };
  const today = todayInIndia(now);
  // 11:00 AM IST is 05:30 UTC. Stored check-in dates are UTC calendar days.
  if (now.getTime() < today + IST_OFFSET_MS) return { ...counts, due: false };
  const arrivalDate = new Date(today + DAY_MS);
  const subscriptions = await prisma.adminPushSubscription.findMany({
    where: { arrivalReminders: true, testConfirmedAt: { not: null }, user: { isAdmin: true, suspended: false } },
  });
  if (!subscriptions.length) return { ...counts, due: true };
  const where = { status: "CONFIRMED", checkIn: { gte: arrivalDate, lt: new Date(arrivalDate.getTime() + DAY_MS) } };
  const [guest, manual] = await Promise.all([
    prisma.booking.findMany({ where, select: ARRIVAL_SELECT }),
    prisma.offlineBooking.findMany({
      where: { status: "CONFIRMED", OR: [
        { stays: { some: { checkIn: where.checkIn } } },
        { stays: { none: {} }, checkIn: where.checkIn },
      ] },
      select: ARRIVAL_SELECT,
    }),
  ]);
  const arrivals: Arrival[] = [
    ...guest.map((booking) => ({ ...booking, kind: "guest" as const })),
    ...manual.map((booking) => ({ ...booking, kind: "manual" as const })),
  ];
  // Expire day-before alerts at midnight in India instead of showing them late.
  const ttl = Math.max(1, Math.floor((arrivalDate.getTime() - IST_OFFSET_MS - now.getTime()) / 1000));
  const jobs = arrivals.flatMap((booking) => subscriptions.map((subscription) => ({ booking, subscription })));
  for (let offset = 0; offset < jobs.length; offset += 5) {
    const results = await Promise.all(jobs.slice(offset, offset + 5).map(({ booking, subscription }) => sendArrival(subscription, booking, arrivalDate, ttl)));
    for (const result of results) counts[result]++;
  }
  return { ...counts, due: true };
}
