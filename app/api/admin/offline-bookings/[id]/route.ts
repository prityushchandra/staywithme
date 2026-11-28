import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { toUtcDate } from "@/lib/dates";
import { clearMemo } from "@/lib/memo";
import { BookingEditError, bookingEditDateSchema, updateBookingBlock } from "@/lib/admin-booking-edit";
import {
  offlineGuestDetailsSchema,
  OfflineGuestDetailsError,
  saveOfflineGuestDetails,
} from "@/lib/offline-booking-guests";

async function requireAdmin() {
  const session = await auth();
  return !!session?.user?.isAdmin;
}

const patchSchema = z.object({
  listingId: z.string().trim().min(1).max(100).optional(),
  updatedAt: z.string().datetime().optional(),
  guestName: z.string().trim().min(1).max(120).optional(),
  guestPhone: z.string().trim().max(40).nullable().optional(),
  guests: z.coerce.number().int().min(1).max(50).optional(),
  checkIn: bookingEditDateSchema.optional(),
  checkOut: bookingEditDateSchema.optional(),
  totalPrice: z.coerce.number().min(0).max(21_474_836.47).optional(),
  amountPaid: z.coerce.number().min(0).max(21_474_836.47).optional(),
  source: z.enum(["OFFLINE", "AIRBNB"]).optional(),
  note: z.string().trim().max(500).nullable().optional(),
  status: z.enum(["CONFIRMED", "CANCELLED"]).optional(),
  // Book on top of already-blocked dates when moving the stay.
  override: z.boolean().optional(),
  guestDetails: offlineGuestDetailsSchema.optional(),
  removeDocumentIds: z.array(z.string().min(1).max(100)).optional(),
});

function toPaise(rupees: number) {
  return Math.round(rupees * 100);
}

function flatLabel(l: { title: string; flatNumber: string | null; block: string | null }) {
  return l.flatNumber ? `${l.flatNumber}${l.block ? `, ${l.block}` : ""}` : l.title;
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await requireAdmin())) {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const { id } = await params;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid update" }, { status: 400 });
  }
  const input = parsed.data;

  try {
    const saved = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "OfflineBooking" WHERE "id" = ${id} FOR UPDATE`;
      const booking = await tx.offlineBooking.findUnique({
        where: { id },
        include: { receipts: { select: { id: true }, orderBy: { createdAt: "desc" }, take: 1 } },
      });
      if (!booking) throw new BookingEditError("Booking not found.", 404);
      if (input.updatedAt && input.updatedAt !== booking.updatedAt.toISOString()) {
        throw new BookingEditError("This booking changed in another window. Refresh and reopen Edit.", 409);
      }
      const listingId = input.listingId ?? booking.listingId;
      const checkIn = input.checkIn ? toUtcDate(input.checkIn) : booking.checkIn;
      const checkOut = input.checkOut ? toUtcDate(input.checkOut) : booking.checkOut;
      if (checkOut <= checkIn) throw new BookingEditError("Check-out must be after check-in.");
      const stayChanged = listingId !== booking.listingId || checkIn.getTime() !== booking.checkIn.getTime() ||
        checkOut.getTime() !== booking.checkOut.getTime();
      const totalPrice = input.totalPrice !== undefined ? toPaise(input.totalPrice) : booking.totalPrice;
      const amountPaid = input.amountPaid !== undefined ? toPaise(input.amountPaid) : booking.amountPaid;
      const data: Prisma.OfflineBookingUncheckedUpdateInput = {
        listingId, checkIn, checkOut, totalPrice, amountPaid, due: Math.max(0, totalPrice - amountPaid),
        ...(input.guestName !== undefined ? { guestName: input.guestName } : {}),
        ...(input.guestPhone !== undefined ? { guestPhone: input.guestPhone || null } : {}),
        ...(input.guests !== undefined ? { guests: input.guests } : {}),
        ...(input.source !== undefined ? { source: input.source } : {}),
        ...(input.note !== undefined ? { note: input.note || null } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      };
      const updated = await tx.offlineBooking.update({ where: { id }, data });
      const guestNameFinal = updated.guestName;
      const guestsFinal = updated.guests;

      if (input.guestDetails !== undefined || input.guests !== undefined ||
          input.guestName !== undefined || input.removeDocumentIds !== undefined) {
        await saveOfflineGuestDetails(
          tx, id, guestsFinal, guestNameFinal, input.guestDetails, input.removeDocumentIds ?? []
        );
      }
      const { listing, blockId } = await updateBookingBlock(tx, {
        listingId, previousListingId: booking.listingId, blockId: booking.blockId,
        checkIn, checkOut, stayChanged, active: updated.status === "CONFIRMED",
        guestName: guestNameFinal, guests: guestsFinal, note: updated.note, override: input.override,
      });

      const receiptId = booking.receipts[0]?.id;
      if (receiptId) {
        await tx.receipt.update({
          where: { id: receiptId },
          data: {
            data: {
              guestName: guestNameFinal,
              guestPhone: updated.guestPhone,
              listingTitle: listing.title,
              flat: flatLabel(listing),
              checkIn: checkIn.toISOString(),
              checkOut: checkOut.toISOString(),
              checkInTime: listing.checkInTime,
              checkOutTime: listing.checkOutTime,
              guests: guestsFinal,
              totalPrice,
              amountPaid,
              due: Math.max(0, totalPrice - amountPaid),
              source: updated.source,
            },
          },
        });
      }
      return blockId !== updated.blockId
        ? tx.offlineBooking.update({ where: { id }, data: { blockId } }) : updated;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 });
    revalidateTag("listings");
    clearMemo();
    return NextResponse.json({ booking: saved });
  } catch (error) {
    if (error instanceof BookingEditError) {
      return NextResponse.json({
        error: error.message, ...(error.conflicts ? { conflict: true, conflicts: error.conflicts } : {}),
      }, { status: error.status });
    }
    if (error instanceof OfflineGuestDetailsError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      return NextResponse.json({ error: "Another booking changed these dates. Refresh and try again." }, { status: 409 });
    }
    console.error("[offline-bookings] could not update booking", error);
    return NextResponse.json({ error: "Could not save booking changes." }, { status: 500 });
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await requireAdmin())) {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const { id } = await params;
  const booking = await prisma.offlineBooking.findUnique({ where: { id } });
  if (!booking) return NextResponse.json({ error: "Booking not found" }, { status: 404 });

  await prisma.$transaction([
    prisma.receipt.deleteMany({ where: { offlineBookingId: id } }),
    prisma.offlineBooking.delete({ where: { id } }),
    ...(booking.blockId ? [prisma.availabilityBlock.deleteMany({ where: { id: booking.blockId } })] : []),
  ]);

  revalidateTag("listings");
  return NextResponse.json({ ok: true });
}
