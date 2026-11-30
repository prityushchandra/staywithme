import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { toUtcDate } from "./dates";
import { GUEST_DOCUMENT_SELECT, guestDocumentGroups } from "./booking-documents";
import { bookingDateSchema } from "./booking-stays";

export const bookingEditDateSchema = bookingDateSchema;

export const guestBookingEditSchema = z.object({
  action: z.literal("edit"),
  updatedAt: z.string().datetime(),
  listingId: z.string().trim().min(1).max(100),
  checkIn: bookingEditDateSchema,
  checkOut: bookingEditDateSchema,
  guests: z.number().int().min(1).max(50),
  contactPhone: z.string().trim().max(40).nullable(),
  reasonForVisit: z.string().trim().max(500).nullable(),
  adminNote: z.string().trim().max(500).nullable(),
}).strict();

type Conflict = { startDate: Date; endDate: Date; kind: string; guestName: string | null };

export class BookingEditError extends Error {
  constructor(message: string, readonly status = 400, readonly conflicts?: Conflict[]) {
    super(message);
    this.name = "BookingEditError";
  }
}

export async function lockBookingListings(tx: Prisma.TransactionClient, listingId: string, previousListingId: string) {
  // Match payment confirmation's listing lock and order both flats to avoid deadlocks.
  const listingIds = [...new Set([previousListingId, listingId])].sort();
  await tx.$queryRaw`SELECT "id" FROM "Listing" WHERE "id" IN (${Prisma.join(listingIds)}) ORDER BY "id" FOR UPDATE`;
  const listing = await tx.listing.findUnique({
    where: { id: listingId },
    select: { id: true, title: true, flatNumber: true, block: true, checkInTime: true, checkOutTime: true },
  });
  if (!listing) throw new BookingEditError("The selected flat no longer exists.", 404);
  return listing;
}

export async function updateBookingBlock(tx: Prisma.TransactionClient, input: {
  listingId: string;
  previousListingId: string;
  blockId: string | null;
  checkIn: Date;
  checkOut: Date;
  stayChanged: boolean;
  active: boolean;
  guestName: string | null;
  guests: number;
  note?: string | null;
  override?: boolean;
  createdById?: string | null;
}) {
  const listing = await lockBookingListings(tx, input.listingId, input.previousListingId);
  const block = input.blockId ? await tx.availabilityBlock.findFirst({
    where: { id: input.blockId, listingId: input.previousListingId, kind: "BOOKING" },
    select: { id: true },
  }) : null;

  if (input.active && (input.stayChanged || !block)) {
    const conflicts = await tx.availabilityBlock.findMany({
      where: {
        listingId: input.listingId, startDate: { lt: input.checkOut }, endDate: { gt: input.checkIn },
        ...(block ? { id: { not: block.id } } : {}),
      },
      select: { startDate: true, endDate: true, kind: true, guestName: true },
    });
    if (conflicts.length && !input.override) {
      throw new BookingEditError("These dates overlap an existing block in the selected flat.", 409, conflicts);
    }
  }

  if (!input.active) {
    if (block) await tx.availabilityBlock.deleteMany({ where: { id: block.id } });
    return { listing, blockId: null };
  }
  const data = {
    listingId: input.listingId, startDate: input.checkIn, endDate: input.checkOut,
    guestName: input.guestName, guests: input.guests,
    ...(input.note !== undefined ? { note: input.note } : {}),
  };
  const saved = block
    ? await tx.availabilityBlock.update({ where: { id: block.id }, data, select: { id: true } })
    : await tx.availabilityBlock.create({ data: { ...data, kind: "BOOKING", createdById: input.createdById }, select: { id: true } });
  return { listing, blockId: saved.id };
}

export async function editGuestBooking(id: string, input: z.infer<typeof guestBookingEditSchema>) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${id} FOR UPDATE`;
    const booking = await tx.booking.findUnique({
      where: { id },
      include: {
        guest: { select: { name: true } },
        couponReservation: { select: { couponId: true } },
        idDocs: { select: GUEST_DOCUMENT_SELECT, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      },
    });
    if (!booking) throw new BookingEditError("Booking not found.", 404);
    if (booking.updatedAt.toISOString() !== input.updatedAt) {
      throw new BookingEditError("This booking changed in another window. Refresh and reopen Edit.", 409);
    }
    const checkIn = toUtcDate(input.checkIn);
    const checkOut = toUtcDate(input.checkOut);
    if (checkOut <= checkIn) throw new BookingEditError("Check-out must be after check-in.");
    const stayChanged = booking.listingId !== input.listingId ||
      booking.checkIn.getTime() !== checkIn.getTime() || booking.checkOut.getTime() !== checkOut.getTime();
    if (booking.source === "ONLINE" && booking.status === "PENDING" &&
        (stayChanged || booking.guests !== input.guests) && (booking.razorpayOrderId || booking.couponReservation)) {
      throw new BookingEditError("Checkout has started. Reconcile or complete payment before changing the flat, dates or guest count.", 409);
    }
    if (input.guests < booking.guests && guestDocumentGroups(booking.idDocs).some((guest) => guest.position >= input.guests)) {
      throw new BookingEditError("This guest count would hide saved guest names or IDs. Keep those guests included.");
    }
    const active = booking.status === "CONFIRMED" || booking.status === "AWAITING_APPROVAL";
    const { blockId } = await updateBookingBlock(tx, {
      listingId: input.listingId, previousListingId: booking.listingId, blockId: booking.blockId,
      checkIn, checkOut, stayChanged, active, guestName: booking.guest.name, guests: input.guests,
    });
    const resolvedConflict = active && stayChanged && input.adminNote === booking.adminNote &&
      booking.adminNote?.startsWith("DATE CONFLICT");
    return tx.booking.update({
      where: { id },
      data: {
        listingId: input.listingId, checkIn, checkOut, guests: input.guests, blockId,
        contactPhone: input.contactPhone || null, reasonForVisit: input.reasonForVisit || null,
        adminNote: resolvedConflict ? null : input.adminNote || null,
        ...(stayChanged ? { reminderSentAt: null } : {}),
      },
      select: { id: true, listingId: true, updatedAt: true },
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 });
}
