import { beforeEach, describe, expect, it, vi } from "vitest";
import { editGuestBooking, guestBookingEditSchema } from "./admin-booking-edit";

const db = vi.hoisted(() => ({
  $transaction: vi.fn(), $queryRaw: vi.fn(),
  booking: { findUnique: vi.fn(), update: vi.fn() },
  listing: { findUnique: vi.fn() },
  availabilityBlock: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
}));
vi.mock("./db", () => ({ prisma: db }));

const booking = {
  id: "stay", listingId: "old-flat", blockId: "own-block", guest: { name: "Example Guest" },
  updatedAt: new Date("2026-11-20T10:00:00Z"), checkIn: new Date("2026-12-01T00:00:00Z"),
  checkOut: new Date("2026-12-03T00:00:00Z"), guests: 2, source: "ONLINE", status: "CONFIRMED",
  totalAmount: 600000, amountPaid: 600000, razorpayOrderId: "order_original", razorpayPaymentId: "pay_original",
  couponReservation: { couponId: "used-coupon" }, adminNote: null, idDocs: [],
};
const input = {
  action: "edit" as const, updatedAt: booking.updatedAt.toISOString(), listingId: "new-flat",
  checkIn: "2026-12-01", checkOut: "2026-12-03", guests: 2,
  contactPhone: "+919000000000", reasonForVisit: "Work visit", adminNote: "Moved at guest request",
};

beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation(async (work: (tx: typeof db) => Promise<unknown>) => work(db));
  db.booking.findUnique.mockResolvedValue(booking);
  db.booking.update.mockImplementation(async ({ data }) => ({ ...booking, ...data }));
  db.listing.findUnique.mockResolvedValue({ id: "new-flat", title: "New flat" });
  db.availabilityBlock.findFirst.mockResolvedValue({ id: booking.blockId });
  db.availabilityBlock.findMany.mockResolvedValue([]);
  db.availabilityBlock.update.mockResolvedValue({ id: booking.blockId });
  db.availabilityBlock.create.mockResolvedValue({ id: "new-block" });
});

describe("admin guest booking edits", () => {
  it.each(["ONLINE", "WHATSAPP"])("moves a confirmed %s stay while preserving payment and guest identity", async (source) => {
    db.booking.findUnique.mockResolvedValue({ ...booking, source });
    await editGuestBooking(booking.id, input);
    expect(db.availabilityBlock.findMany).toHaveBeenCalledWith({
      where: {
        listingId: "new-flat", startDate: { lt: booking.checkOut }, endDate: { gt: booking.checkIn },
        id: { not: booking.blockId },
      },
      select: { startDate: true, endDate: true, kind: true, guestName: true },
    });
    expect(db.availabilityBlock.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: booking.blockId },
      data: expect.objectContaining({ listingId: "new-flat", startDate: booking.checkIn, endDate: booking.checkOut }),
    }));
    const data = db.booking.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ listingId: "new-flat", blockId: booking.blockId, reminderSentAt: null });
    for (const field of ["totalAmount", "amountPaid", "razorpayOrderId", "razorpayPaymentId", "couponReservation", "guestId", "status"]) {
      expect(data).not.toHaveProperty(field);
    }
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: "Serializable" }));
  });

  it("keeps both flats unchanged when the destination dates conflict", async () => {
    const conflict = { startDate: booking.checkIn, endDate: booking.checkOut, kind: "BOOKING", guestName: "Another guest" };
    db.availabilityBlock.findMany.mockResolvedValue([conflict]);
    await expect(editGuestBooking(booking.id, input)).rejects.toMatchObject({ status: 409, conflicts: [conflict] });
    expect(db.availabilityBlock.update).not.toHaveBeenCalled();
    expect(db.availabilityBlock.deleteMany).not.toHaveBeenCalled();
    expect(db.booking.update).not.toHaveBeenCalled();
  });

  it("can rehouse a paid approval request that had no calendar hold", async () => {
    const adminNote = "DATE CONFLICT - refund or re-house the guest";
    db.booking.findUnique.mockResolvedValue({ ...booking, status: "AWAITING_APPROVAL", blockId: null, adminNote });
    await editGuestBooking(booking.id, { ...input, adminNote });
    expect(db.availabilityBlock.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ listingId: "new-flat", kind: "BOOKING", guests: 2 }),
    }));
    expect(db.booking.update.mock.calls[0][0].data).toMatchObject({ blockId: "new-block", adminNote: null });
  });

  it.each(["CANCELLED", "PENDING"])("edits a %s WhatsApp booking without reserving any dates", async (status) => {
    db.booking.findUnique.mockResolvedValue({ ...booking, source: "WHATSAPP", status, blockId: null });
    await editGuestBooking(booking.id, input);
    expect(db.availabilityBlock.findMany).not.toHaveBeenCalled();
    expect(db.availabilityBlock.create).not.toHaveBeenCalled();
    expect(db.booking.update.mock.calls[0][0].data).toMatchObject({ listingId: "new-flat", blockId: null });
  });

  it("rejects a stale editor before touching its calendar", async () => {
    await expect(editGuestBooking(booking.id, { ...input, updatedAt: "2026-11-19T10:00:00.000Z" }))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining("another window") });
    expect(db.listing.findUnique).not.toHaveBeenCalled();
    expect(db.booking.update).not.toHaveBeenCalled();
  });

  it.each([null, { couponId: "locked-coupon" }])("does not alter a stay during active checkout", async (couponReservation) => {
    db.booking.findUnique.mockResolvedValue({
      ...booking, status: "PENDING", couponReservation,
      razorpayOrderId: couponReservation ? null : booking.razorpayOrderId,
    });
    await expect(editGuestBooking(booking.id, input)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("Checkout has started") });
    expect(db.booking.update).not.toHaveBeenCalled();
  });

  it("keeps saved companions visible instead of silently dropping their IDs", async () => {
    db.booking.findUnique.mockResolvedValue({ ...booking, idDocs: [{
      id: "companion", position: 1, name: "Companion", docName: "id.pdf", docSize: 10, documents: [],
    }] });
    await expect(editGuestBooking(booking.id, { ...input, guests: 1 }))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining("hide saved guest") });
    expect(db.booking.update).not.toHaveBeenCalled();
  });

  it("updates contact details without rechecking an unchanged, already-held stay", async () => {
    await editGuestBooking(booking.id, { ...input, listingId: booking.listingId });
    expect(db.availabilityBlock.findMany).not.toHaveBeenCalled();
    expect(db.booking.update.mock.calls[0][0].data).not.toHaveProperty("reminderSentAt");
  });

  it("rejects a deleted destination flat and reversed dates", async () => {
    db.listing.findUnique.mockResolvedValue(null);
    await expect(editGuestBooking(booking.id, input)).rejects.toMatchObject({ status: 404 });
    await expect(editGuestBooking(booking.id, { ...input, checkOut: input.checkIn }))
      .rejects.toMatchObject({ status: 400 });
    expect(db.booking.update).not.toHaveBeenCalled();
  });

  it("rejects impossible dates and attempts to edit payment fields", () => {
    expect(guestBookingEditSchema.safeParse({ ...input, checkIn: "2026-02-31" }).success).toBe(false);
    expect(guestBookingEditSchema.safeParse({ ...input, amountPaid: 1 }).success).toBe(false);
  });
});
