import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { BookingEditError, lockBookingListings, updateBookingBlock } from "./admin-booking-edit";
import { getBookingStays, type BookingStay } from "./booking-stays";

type StoredStay = BookingStay & { blockId: string | null };
type PreviousBooking = StoredStay & { listingId: string; stays?: readonly StoredStay[] };

export function manualBookingBlockIds(booking: PreviousBooking): string[] {
  return [...new Set([booking.blockId, ...(booking.stays ?? []).map((stay) => stay.blockId)].filter((id): id is string => !!id))];
}

export async function updateManualBookingStays(tx: Prisma.TransactionClient, input: {
  previous: PreviousBooking;
  listingId: string;
  stays: readonly BookingStay[];
  active: boolean;
  guestName: string;
  guests: number;
  note?: string | null;
  override?: boolean;
  createdById?: string | null;
}) {
  const previous = getBookingStays(input.previous);
  const stayChanged = input.listingId !== input.previous.listingId || previous.length !== input.stays.length ||
    input.stays.some((stay, index) => stay.checkIn.getTime() !== previous[index]?.checkIn.getTime() ||
      stay.checkOut.getTime() !== previous[index]?.checkOut.getTime());
  if (input.stays.length === 1 && previous.length === 1) {
    const result = await updateBookingBlock(tx, {
      ...input, ...input.stays[0], previousListingId: input.previous.listingId,
      blockId: input.previous.blockId, stayChanged,
    });
    return { listing: result.listing, stays: [{ ...input.stays[0], blockId: result.blockId }] };
  }

  const listing = await lockBookingListings(tx, input.listingId, input.previous.listingId);
  const blocks = await tx.availabilityBlock.findMany({
    where: { id: { in: manualBookingBlockIds(input.previous) }, listingId: input.previous.listingId, kind: "BOOKING" },
    select: { id: true, startDate: true, endDate: true },
  });
  const ids = blocks.map((block) => block.id);
  const matches = input.stays.map((stay) => blocks.find((block) =>
    block.startDate.getTime() === stay.checkIn.getTime() && block.endDate.getTime() === stay.checkOut.getTime()));
  const intact = !stayChanged && blocks.length === input.stays.length && matches.every(Boolean);
  if (input.active && !intact) {
    const conflicts = await tx.availabilityBlock.findMany({
      where: {
        listingId: input.listingId, id: { notIn: ids },
        OR: input.stays.map((stay) => ({ startDate: { lt: stay.checkOut }, endDate: { gt: stay.checkIn } })),
      },
      select: { startDate: true, endDate: true, kind: true, guestName: true },
    });
    if (conflicts.length && !input.override) throw new BookingEditError("These dates overlap an existing block in the selected flat.", 409, conflicts);
  }
  const details = { guestName: input.guestName, guests: input.guests, note: input.note };
  if (input.active && intact) {
    await tx.availabilityBlock.updateMany({ where: { id: { in: ids } }, data: details });
    return { listing, stays: input.stays.map((stay, index) => ({ ...stay, blockId: matches[index]!.id })) };
  }
  if (ids.length) await tx.availabilityBlock.deleteMany({ where: { id: { in: ids } } });
  if (!input.active) return { listing, stays: input.stays.map((stay) => ({ ...stay, blockId: null })) };
  const stays = input.stays.map((stay) => ({ ...stay, blockId: randomUUID() }));
  await tx.availabilityBlock.createMany({ data: stays.map((stay) => ({
    id: stay.blockId, listingId: input.listingId, startDate: stay.checkIn, endDate: stay.checkOut,
    kind: "BOOKING", ...details, createdById: input.createdById,
  })) });
  return { listing, stays };
}
