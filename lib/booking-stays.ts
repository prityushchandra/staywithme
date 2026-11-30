import { z } from "zod";
import { stayNights } from "./pnl-compute";

export type BookingStay = { checkIn: Date; checkOut: Date };
export type BookingStayInput = { checkIn: string; checkOut: string };

export const bookingDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a check-in and check-out date.").refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Choose a valid calendar date.");

export const bookingStaysSchema = z.array(z.object({
  checkIn: bookingDateSchema,
  checkOut: bookingDateSchema,
}).strict().refine((range) => range.checkOut > range.checkIn, {
  message: "Check-out must be after check-in for every date range.", path: ["checkOut"],
})).min(1, "Add at least one date range.").superRefine((ranges, context) => {
  const sorted = ranges.map((range, index) => ({ ...range, index })).sort((a, b) => a.checkIn.localeCompare(b.checkIn));
  for (let index = 1; index < sorted.length; index++) {
    if (sorted[index].checkIn < sorted[index - 1].checkOut) context.addIssue({
      code: z.ZodIssueCode.custom, path: [sorted[index].index, "checkIn"], message: "Date ranges in the same booking must not overlap.",
    });
  }
}).transform((ranges) => [...ranges].sort((a, b) => a.checkIn.localeCompare(b.checkIn)));

export function getBookingStays(booking: BookingStay & { stays?: readonly BookingStay[] }): readonly BookingStay[] {
  return booking.stays?.length ? booking.stays : [{ checkIn: booking.checkIn, checkOut: booking.checkOut }];
}

export function totalStayNights(stays: readonly BookingStay[]): number {
  return stays.reduce((total, stay) => total + stayNights(stay.checkIn, stay.checkOut), 0);
}

export function serializeStays(stays: readonly BookingStay[]): BookingStayInput[] {
  return stays.map((stay) => ({ checkIn: stay.checkIn.toISOString(), checkOut: stay.checkOut.toISOString() }));
}
