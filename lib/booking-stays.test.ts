import { describe, expect, it } from "vitest";
import { bookingStaysSchema, getBookingStays, totalStayNights } from "./booking-stays";

const stay = (checkIn: string, checkOut: string) => ({ checkIn, checkOut });
const dates = (checkIn: string, checkOut: string) => ({ checkIn: new Date(checkIn), checkOut: new Date(checkOut) });

describe("manual booking date ranges", () => {
  it("sorts separate or adjoining stays without merging or charging for gaps", () => {
    const input = [stay("2027-01-10", "2027-01-13"), stay("2026-12-30", "2027-01-01"), stay("2027-01-01", "2027-01-02")];
    const parsed = bookingStaysSchema.parse(input);
    expect(parsed).toEqual([input[1], input[2], input[0]]);
    expect(input[0].checkIn).toBe("2027-01-10");
    expect(totalStayNights(parsed.map((range) => dates(range.checkIn, range.checkOut)))).toBe(6);
  });

  it.each([
    [],
    [stay("", "2027-01-02")],
    [stay("2027-02-29", "2027-03-02")],
    [stay("2027-01-02", "2027-01-02")],
    [stay("2027-01-03", "2027-01-02")],
    [stay("2027-01-01", "2027-01-04"), stay("2027-01-03", "2027-01-06")],
    [stay("2027-01-01", "2027-01-08"), stay("2027-01-02", "2027-01-03")],
  ])("rejects incomplete, impossible or overlapping ranges: %j", (...ranges) => {
    expect(bookingStaysSchema.safeParse(ranges).success).toBe(false);
  });

  it("keeps legacy single stays but counts only selected nights for multi-range bookings", () => {
    const legacy = dates("2027-01-01", "2027-01-13");
    expect(totalStayNights(getBookingStays({ ...legacy, stays: [] }))).toBe(12);
    expect(totalStayNights(getBookingStays({ ...legacy, stays: [
      dates("2027-01-01", "2027-01-03"), dates("2027-01-10", "2027-01-13"),
    ] }))).toBe(5);
  });
});
