import { NextResponse, after } from "next/server";
import { revalidateTag } from "next/cache";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { toUtcDate } from "@/lib/dates";
import { BookingEditError } from "@/lib/admin-booking-edit";
import { bookingDateSchema, bookingStaysSchema, serializeStays } from "@/lib/booking-stays";
import { updateManualBookingStays } from "@/lib/offline-booking-stays";
import { clearMemo } from "@/lib/memo";
import { withReceiptNumber } from "@/lib/receipts";
import { syncOfflineBooking, syncReceipt } from "@/lib/google-sheets";
import {
  normalizeOfflineGuests,
  offlineGuestDetailsSchema,
  OfflineGuestDetailsError,
} from "@/lib/offline-booking-guests";

async function requireAdmin() {
  const session = await auth();
  return !!session?.user?.isAdmin;
}

const bookingSchema = z.object({
  listingId: z.string().trim().min(1),
  guestName: z.string().trim().min(1).max(120),
  guestPhone: z.string().trim().max(40).optional(),
  guests: z.coerce.number().int().min(1).max(50),
  checkIn: bookingDateSchema,
  checkOut: bookingDateSchema,
  dateRanges: bookingStaysSchema.optional(),
  totalPrice: z.coerce.number().min(0).max(21_474_836.47),
  amountPaid: z.coerce.number().min(0).max(21_474_836.47).default(0),
  source: z.enum(["OFFLINE", "AIRBNB"]).default("OFFLINE"),
  note: z.string().trim().max(500).optional(),
  guestDetails: offlineGuestDetailsSchema.optional(),
  // Admin chose to book on top of already-blocked dates.
  override: z.boolean().default(false),
});

function toPaise(rupees: number) {
  return Math.round(rupees * 100);
}

function flatLabel(listing: { title: string; flatNumber: string | null; block: string | null }) {
  return listing.flatNumber ? `${listing.flatNumber}${listing.block ? `, ${listing.block}` : ""}` : listing.title;
}

export async function GET() {
  if (!(await requireAdmin())) {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const bookings = await prisma.offlineBooking.findMany({
    include: { listing: { select: { title: true, flatNumber: true, block: true } }, receipts: { select: { number: true } }, stays: { orderBy: { checkIn: "asc" } } },
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  return NextResponse.json({ bookings });
}

export async function POST(req: Request) {
  if (!(await requireAdmin())) {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const session = await auth();
  const parsed = bookingSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid booking details" },
      { status: 400 }
    );
  }

  const input = parsed.data;
  let guestDetails: ReturnType<typeof normalizeOfflineGuests>;
  try {
    guestDetails = normalizeOfflineGuests(input.guestName, input.guestDetails, input.guests);
  } catch (error) {
    if (!(error instanceof OfflineGuestDetailsError)) throw error;
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  const parsedStays = bookingStaysSchema.safeParse(input.dateRanges ?? [{ checkIn: input.checkIn, checkOut: input.checkOut }]);
  if (!parsedStays.success) return NextResponse.json({ error: parsedStays.error.issues[0].message }, { status: 400 });
  const stays = parsedStays.data.map((stay) => ({ checkIn: toUtcDate(stay.checkIn), checkOut: toUtcDate(stay.checkOut) }));
  const checkIn = stays[0].checkIn;
  const checkOut = stays[stays.length - 1].checkOut;

  const totalPrice = toPaise(input.totalPrice);
  const amountPaid = toPaise(input.amountPaid);
  const due = Math.max(0, totalPrice - amountPaid);

  try {
    const { result: { booking, listing }, receiptNumber } = await withReceiptNumber((receiptNumber) =>
      prisma.$transaction(async (tx) => {
        const { listing, stays: heldStays } = await updateManualBookingStays(tx, {
          previous: { listingId: input.listingId, checkIn, checkOut, blockId: null },
          listingId: input.listingId, stays, active: true, guestName: input.guestName,
          guests: input.guests, note: input.note, override: input.override,
          createdById: session?.user?.id ?? null,
        });
        const created = await tx.offlineBooking.create({
          data: {
            listingId: input.listingId,
            guestName: input.guestName,
            guestPhone: input.guestPhone || null,
            guests: input.guests,
            checkIn,
            checkOut,
            totalPrice,
            amountPaid,
            due,
            source: input.source,
            status: "CONFIRMED",
            note: input.note || null,
            blockId: heldStays[0].blockId,
            ...(heldStays.length > 1 ? { stays: { createMany: { data: heldStays } } } : {}),
            publicToken: crypto.randomUUID().replace(/-/g, ""),
            createdById: session?.user?.id ?? null,
            guestDetails: { create: guestDetails },
          },
        });

        await tx.receipt.create({
          data: {
            number: receiptNumber,
            type: "BOOKING",
            offlineBookingId: created.id,
            refId: created.id,
            data: {
              guestName: input.guestName,
              guestPhone: input.guestPhone || null,
              listingTitle: listing.title,
              flat: flatLabel(listing),
              checkIn: checkIn.toISOString(),
              checkOut: checkOut.toISOString(),
              dateRanges: serializeStays(stays),
              checkInTime: listing.checkInTime,
              checkOutTime: listing.checkOutTime,
              guests: input.guests,
              totalPrice,
              amountPaid,
              due,
              source: input.source,
            },
          },
        });

        return { booking: created, listing };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 })
    );

    after(async () => {
      await Promise.allSettled([
        syncOfflineBooking({
          receiptNumber,
          listingTitle: listing.title,
          flat: flatLabel(listing),
          guestName: booking.guestName,
          guestPhone: booking.guestPhone,
          checkIn: booking.checkIn,
          checkOut: booking.checkOut,
          dateRanges: stays,
          guests: booking.guests,
          totalPrice: booking.totalPrice,
          amountPaid: booking.amountPaid,
          due: booking.due,
          source: booking.source,
          status: booking.status,
          createdAt: booking.createdAt,
        }),
        syncReceipt({ number: receiptNumber, type: "BOOKING", who: booking.guestName, amount: booking.totalPrice, createdAt: booking.createdAt }),
      ]);
    });

    revalidateTag("listings");
    clearMemo();
    return NextResponse.json({ id: booking.id, receiptNumber, receiptUrl: `/api/receipts/booking/${booking.id}` }, { status: 201 });
  } catch (e) {
    if (e instanceof BookingEditError) return NextResponse.json({
      error: e.message, ...(e.conflicts ? { conflict: true, conflicts: e.conflicts } : {}),
    }, { status: e.status });
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2034") {
      return NextResponse.json({ error: "Another booking changed these dates. Refresh and try again." }, { status: 409 });
    }
    console.error("[offline-bookings] could not record booking", e);
    return NextResponse.json({ error: "Could not record booking" }, { status: 500 });
  }
}
