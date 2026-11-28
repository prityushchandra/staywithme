import { NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { revalidateTag } from "next/cache";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { confirmBooking, cancelBooking } from "@/lib/bookings";
import { approveOnlineBooking, rejectOnlineBooking, reconcileBookingPayment } from "@/lib/online-bookings";
import { BookingEditError, editGuestBooking, guestBookingEditSchema } from "@/lib/admin-booking-edit";
import { clearMemo } from "@/lib/memo";

export const maxDuration = 60;

const schema = z.discriminatedUnion("action", [guestBookingEditSchema, z.object({
  action: z.enum(["confirm", "cancel", "approve", "reject", "reconcile"]),
  note: z.string().trim().max(500).optional(),
})]);

// Admin confirms or cancels a booking. Confirm blocks the dates + notifies host
// & guest over WhatsApp; cancel frees the dates + notifies.
//
// "approve"/"reject" are the online (paid) variants: the money has already been
// taken, so approve only flips the status and messages everyone, while reject
// releases the nights WITHOUT a refund, per the stated policy.
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.isAdmin) {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const { id } = await params;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid booking update" }, { status: 400 });
  }

  if (parsed.data.action === "edit") {
    try {
      const booking = await editGuestBooking(id, parsed.data);
      revalidateTag("listings");
      clearMemo();
      return NextResponse.json({ ok: true, booking });
    } catch (error) {
      if (error instanceof BookingEditError) {
        return NextResponse.json({ error: error.message, conflicts: error.conflicts }, { status: error.status });
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
        return NextResponse.json({ error: "Another booking changed these dates. Refresh and try again." }, { status: 409 });
      }
      console.error("[admin-bookings] could not update booking", { bookingId: id, error });
      return NextResponse.json({ error: "Could not save booking changes." }, { status: 500 });
    }
  }

  const { action, note } = parsed.data;
  if (action === "reconcile") {
    try {
      const booking = await prisma.booking.findUnique({
        where: { id },
        select: { guestId: true, source: true },
      });
      if (!booking || booking.source !== "ONLINE") {
        return NextResponse.json({ error: "Online booking not found" }, { status: 404 });
      }
      const result = await reconcileBookingPayment(id, booking.guestId);
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
      return NextResponse.json(result);
    } catch (error) {
      console.error("Admin payment reconciliation failed", { bookingId: id, error });
      return NextResponse.json({ error: "Could not check Razorpay. Please retry; do not request another payment yet." }, { status: 502 });
    }
  }
  const result =
    action === "confirm"
      ? await confirmBooking(id)
      : action === "cancel"
        ? await cancelBooking(id)
        : action === "approve"
          ? await approveOnlineBooking(id)
          : await rejectOnlineBooking(id, note);

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
