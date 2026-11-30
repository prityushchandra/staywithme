import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as createBooking } from "./route";
import { DELETE as deleteBooking, PATCH } from "./[id]/route";
import { POST as uploadId } from "./[id]/guests/route";
import { GET as readManualId } from "./docs/[docId]/route";
import { GET as readGuestId } from "../bookings/docs/[docId]/route";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  db: {
    $transaction: vi.fn(), $queryRaw: vi.fn(),
    listing: { findUnique: vi.fn() },
    offlineBooking: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    offlineBookingStay: { createMany: vi.fn(), deleteMany: vi.fn() },
    offlineBookingGuest: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
    offlineBookingGuestDocument: { upsert: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
    bookingGuest: { findUnique: vi.fn() },
    bookingGuestDocument: { findUnique: vi.fn() },
    availabilityBlock: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), create: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn(), delete: vi.fn() },
    receipt: { create: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
  },
}));

vi.mock("@/lib/db", () => ({ prisma: mocks.db }));
vi.mock("@/lib/auth", () => ({ auth: mocks.auth }));
vi.mock("next/cache", () => ({ revalidateTag: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/server")>(), after: vi.fn(),
}));
vi.mock("@/lib/memo", () => ({ clearMemo: vi.fn() }));
vi.mock("@/lib/receipts", () => ({
  withReceiptNumber: async (save: (number: string) => Promise<unknown>) => ({
    result: await save("SWM-TEST-0001"), receiptNumber: "SWM-TEST-0001",
  }),
}));
vi.mock("@/lib/google-sheets", () => ({ syncOfflineBooking: vi.fn(), syncReceipt: vi.fn() }));

const booking = {
  id: "synthetic-booking", listingId: "synthetic-flat",
  guestName: "Primary Guest", guestPhone: null, guests: 2,
  checkIn: new Date("2025-10-01T00:00:00Z"), checkOut: new Date("2025-10-03T00:00:00Z"),
  totalPrice: 100000, amountPaid: 100000, due: 0, source: "OFFLINE", status: "CONFIRMED",
  blockId: "synthetic-block", publicToken: "synthetic-token", createdAt: new Date("2025-09-01T00:00:00Z"),
  updatedAt: new Date("2025-09-01T00:00:00Z"),
  listing: { id: "synthetic-flat", title: "Example flat", flatNumber: "908", block: "B", checkInTime: null, checkOutTime: null },
  receipts: [{ id: "synthetic-receipt" }],
};
const document = { id: "synthetic-guest", position: 1, name: "Companion Guest", docName: "sample.pdf", docSize: 21, documents: [] };
const attachment = { id: "synthetic-doc", docName: "sample.pdf", docSize: 21 };
const params = () => ({ params: Promise.resolve({ id: booking.id }) });
const docParams = () => ({ params: Promise.resolve({ docId: document.id }) });
const pdf = () => new File(["%PDF-1.4\nSynthetic ID"], "sample.pdf", { type: "application/pdf" });

function jsonRequest(body: unknown) {
  return new Request("http://localhost/api/admin/offline-bookings", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

function uploadRequest(position = 1, file = pdf(), uploadId = crypto.randomUUID()) {
  const form = new FormData();
  form.set("position", String(position));
  form.set("name", "Companion Guest");
  form.set("file", file);
  form.set("uploadId", uploadId);
  return new Request("http://localhost/api/admin/offline-bookings/synthetic-booking/guests", { method: "POST", body: form });
}

const createInput = {
  listingId: booking.listingId, guestName: booking.guestName, guests: 2,
  checkIn: "2025-10-01", checkOut: "2025-10-03", totalPrice: 1000, amountPaid: 1000,
};

beforeEach(() => {
  vi.resetAllMocks();
  const db = mocks.db;
  mocks.auth.mockResolvedValue({ user: { id: "configured-test-admin", isAdmin: true } });
  db.$transaction.mockImplementation(async (work: (tx: typeof db) => Promise<unknown>) => work(db));
  db.listing.findUnique.mockResolvedValue(booking.listing);
  db.offlineBooking.findUnique.mockResolvedValue(booking);
  db.offlineBooking.create.mockResolvedValue(booking);
  db.offlineBooking.update.mockImplementation(async ({ data }: { data: Partial<typeof booking> }) => ({ ...booking, ...data }));
  db.offlineBookingGuest.findMany.mockResolvedValue([]);
  db.offlineBookingGuest.findUnique.mockResolvedValue(null);
  db.offlineBookingGuest.upsert.mockResolvedValue(document);
  db.offlineBookingGuestDocument.upsert.mockResolvedValue(attachment);
  db.offlineBookingGuestDocument.findUnique.mockResolvedValue(null);
  db.bookingGuest.findUnique.mockResolvedValue(null);
  db.bookingGuestDocument.findUnique.mockResolvedValue(null);
  db.availabilityBlock.findMany.mockResolvedValue([]);
  db.availabilityBlock.findFirst.mockResolvedValue({ id: booking.blockId });
  db.availabilityBlock.update.mockResolvedValue({ id: booking.blockId });
  db.availabilityBlock.create.mockResolvedValue({ id: "new-block" });
});

describe("manual booking flat changes", () => {
  const destination = { ...booking.listing, id: "new-flat", title: "Another flat", flatNumber: "909", checkInTime: "2:00 PM" };

  it("moves the linked calendar block and receipt while retaining the agreed amounts", async () => {
    mocks.db.listing.findUnique.mockResolvedValue(destination);
    const response = await PATCH(jsonRequest({ listingId: destination.id, updatedAt: booking.updatedAt.toISOString() }), params());
    expect(response.status).toBe(200);
    expect(mocks.db.availabilityBlock.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: booking.blockId }, data: expect.objectContaining({ listingId: destination.id }),
    }));
    expect(mocks.db.receipt.update.mock.calls[0][0].data.data).toMatchObject({
      flat: "909, B", listingTitle: destination.title, checkInTime: "2:00 PM",
      totalPrice: booking.totalPrice, amountPaid: booking.amountPaid,
    });
  });

  it("reports conflicts at the new flat even when dates have not changed", async () => {
    mocks.db.availabilityBlock.findMany.mockResolvedValue([{
      startDate: booking.checkIn, endDate: booking.checkOut, kind: "BOOKING", guestName: "Another guest",
    }]);
    const response = await PATCH(jsonRequest({ listingId: destination.id }), params());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ conflict: true });
    expect(mocks.db.availabilityBlock.update).not.toHaveBeenCalled();
    expect(mocks.db.receipt.update).not.toHaveBeenCalled();
    expect(mocks.db.availabilityBlock.findMany.mock.calls[0][0].where.listingId).toBe(destination.id);
  });

  it("retains the explicit manual override without deleting the other booking's hold", async () => {
    mocks.db.availabilityBlock.findMany.mockResolvedValue([{ startDate: booking.checkIn, endDate: booking.checkOut }]);
    expect((await PATCH(jsonRequest({ listingId: destination.id, override: true }), params())).status).toBe(200);
    expect(mocks.db.availabilityBlock.deleteMany).not.toHaveBeenCalled();
    expect(mocks.db.availabilityBlock.update.mock.calls[0][0].where).toEqual({ id: booking.blockId });
  });

  it("allows correcting a cancelled stay without blocking its new flat", async () => {
    mocks.db.offlineBooking.findUnique.mockResolvedValue({ ...booking, status: "CANCELLED", blockId: null });
    mocks.db.offlineBooking.update.mockResolvedValue({ ...booking, status: "CANCELLED", blockId: null, listingId: destination.id });
    expect((await PATCH(jsonRequest({ listingId: destination.id }), params())).status).toBe(200);
    expect(mocks.db.availabilityBlock.create).not.toHaveBeenCalled();
    expect(mocks.db.availabilityBlock.update).not.toHaveBeenCalled();
  });

  it("rejects stale forms and impossible dates before changing the booking", async () => {
    expect((await PATCH(jsonRequest({ updatedAt: "2024-01-01T00:00:00Z" }), params())).status).toBe(409);
    expect((await PATCH(jsonRequest({ checkIn: "2026-02-31" }), params())).status).toBe(400);
    expect(mocks.db.offlineBooking.update).not.toHaveBeenCalled();
  });
});

describe("multi-range manual bookings", () => {
  const dateRanges = [
    { checkIn: "2025-10-01", checkOut: "2025-10-03" },
    { checkIn: "2025-10-10", checkOut: "2025-10-13" },
  ];
  const stays = dateRanges.map((range, index) => ({
    checkIn: new Date(range.checkIn), checkOut: new Date(range.checkOut),
    blockId: index === 0 ? booking.blockId : "second-block",
  }));
  const multiBooking = { ...booking, checkOut: stays[1].checkOut, stays };
  const blocks = stays.map((stay) => ({ id: stay.blockId, startDate: stay.checkIn, endDate: stay.checkOut }));
  const serialized = stays.map(({ checkIn, checkOut }) => ({ checkIn: checkIn.toISOString(), checkOut: checkOut.toISOString() }));

  function existingBooking() {
    mocks.db.offlineBooking.findUnique.mockResolvedValue(multiBooking);
    mocks.db.availabilityBlock.findMany.mockImplementation(async ({ where }: { where: { id?: { in?: string[] } } }) => {
      const ids = where.id?.in;
      return ids ? blocks.filter((block) => ids.includes(block.id)) : [];
    });
  }

  it("creates one booking and receipt with distinct holds and one agreed total, in date order", async () => {
    const response = await createBooking(jsonRequest({ ...createInput, dateRanges: [...dateRanges].reverse() }));
    expect(response.status).toBe(201);
    expect(mocks.db.offlineBooking.create).toHaveBeenCalledOnce();
    expect(mocks.db.receipt.create).toHaveBeenCalledOnce();
    const data = mocks.db.offlineBooking.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ checkIn: stays[0].checkIn, checkOut: stays[1].checkOut, totalPrice: 100000, amountPaid: 100000 });
    expect(data.stays.createMany.data).toHaveLength(2);
    expect(data.stays.createMany.data.map(({ blockId }: { blockId: string }) => blockId)).toEqual(
      mocks.db.availabilityBlock.createMany.mock.calls[0][0].data.map(({ id }: { id: string }) => id));
    expect(data.blockId).toBe(data.stays.createMany.data[0].blockId);
    expect(mocks.db.availabilityBlock.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      OR: stays.map((stay) => ({ startDate: { lt: stay.checkOut }, endDate: { gt: stay.checkIn } })),
    }) }));
    expect(mocks.db.receipt.create.mock.calls[0][0].data.data).toMatchObject({ dateRanges: serialized, totalPrice: 100000 });
    expect(mocks.db.$transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: "Serializable" }));
  });

  it("rejects self-overlap even with override, before creating any holds", async () => {
    const response = await createBooking(jsonRequest({
      ...createInput, override: true, dateRanges: [dateRanges[0], { checkIn: "2025-10-02", checkOut: "2025-10-05" }],
    }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("overlap");
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });

  it("reports a conflict in a later range without leaving a partial booking", async () => {
    const conflict = { startDate: stays[1].checkIn, endDate: stays[1].checkOut, kind: "BOOKING", guestName: "Another guest" };
    mocks.db.availabilityBlock.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([conflict]);
    const response = await createBooking(jsonRequest({ ...createInput, dateRanges }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ conflict: true, conflicts: [expect.objectContaining({ guestName: "Another guest" })] });
    expect(mocks.db.availabilityBlock.createMany).not.toHaveBeenCalled();
    expect(mocks.db.offlineBooking.create).not.toHaveBeenCalled();
    expect(mocks.db.receipt.create).not.toHaveBeenCalled();
  });

  it("keeps all holds when editing amounts and updates the complete receipt", async () => {
    existingBooking();
    expect((await PATCH(jsonRequest({ totalPrice: 1250, amountPaid: 1000 }), params())).status).toBe(200);
    expect(mocks.db.availabilityBlock.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: blocks.map((block) => block.id) } } }));
    expect(mocks.db.availabilityBlock.createMany).not.toHaveBeenCalled();
    expect(mocks.db.availabilityBlock.deleteMany).not.toHaveBeenCalled();
    expect(mocks.db.receipt.update.mock.calls[0][0].data.data).toMatchObject({ dateRanges: serialized, totalPrice: 125000, due: 25000 });
  });

  it("moves every range to the chosen flat and releases all previous holds", async () => {
    existingBooking();
    expect((await PATCH(jsonRequest({ listingId: "another-flat", dateRanges }), params())).status).toBe(200);
    expect(mocks.db.availabilityBlock.deleteMany).toHaveBeenCalledWith({ where: { id: { in: blocks.map((block) => block.id) } } });
    const holds = mocks.db.availabilityBlock.createMany.mock.calls[0][0].data;
    expect(holds).toHaveLength(2);
    holds.forEach((hold: { listingId: string }) => expect(hold.listingId).toBe("another-flat"));
    expect(mocks.db.offlineBookingStay.createMany.mock.calls[0][0].data).toEqual(holds.map((hold: { id: string; startDate: Date; endDate: Date }) => ({
      bookingId: booking.id, checkIn: hold.startDate, checkOut: hold.endDate, blockId: hold.id,
    })));
  });

  it("converts an existing single-range booking to several stays and back without stale holds", async () => {
    mocks.db.availabilityBlock.findMany.mockResolvedValueOnce([blocks[0]]).mockResolvedValueOnce([]);
    expect((await PATCH(jsonRequest({ dateRanges }), params())).status).toBe(200);
    expect(mocks.db.offlineBookingStay.createMany.mock.calls[0][0].data).toHaveLength(2);
    expect(mocks.db.availabilityBlock.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [booking.blockId] } } });
    existingBooking();
    mocks.db.offlineBookingStay.createMany.mockClear();
    expect((await PATCH(jsonRequest({ dateRanges: [dateRanges[0]] }), params())).status).toBe(200);
    expect(mocks.db.offlineBookingStay.deleteMany).toHaveBeenCalledWith({ where: { bookingId: booking.id } });
    expect(mocks.db.offlineBookingStay.createMany).not.toHaveBeenCalled();
    expect(mocks.db.availabilityBlock.createMany.mock.lastCall![0].data).toHaveLength(1);
    expect(mocks.db.availabilityBlock.deleteMany).toHaveBeenLastCalledWith({ where: { id: { in: blocks.map((block) => block.id) } } });
  });

  it("cancels every range while retaining the dates, then recreates their holds on reactivation", async () => {
    existingBooking();
    expect((await PATCH(jsonRequest({ status: "CANCELLED" }), params())).status).toBe(200);
    expect(mocks.db.availabilityBlock.deleteMany).toHaveBeenCalledWith({ where: { id: { in: blocks.map((block) => block.id) } } });
    const cancelledStays = stays.map((stay) => ({ ...stay, blockId: null }));
    expect(mocks.db.offlineBookingStay.createMany).toHaveBeenCalledWith({ data: cancelledStays.map((stay) => ({ bookingId: booking.id, ...stay })) });
    expect(mocks.db.availabilityBlock.createMany).not.toHaveBeenCalled();
    mocks.db.offlineBooking.findUnique.mockResolvedValue({ ...multiBooking, status: "CANCELLED", blockId: null, stays: cancelledStays });
    expect((await PATCH(jsonRequest({ status: "CONFIRMED" }), params())).status).toBe(200);
    expect(mocks.db.availabilityBlock.createMany.mock.calls[0][0].data).toHaveLength(2);
  });

  it("does not collapse a multi-range booking when a legacy client edits the outer bounds", async () => {
    existingBooking();
    expect((await PATCH(jsonRequest({ checkOut: "2025-10-20" }), params())).status).toBe(400);
    expect(mocks.db.offlineBooking.update).not.toHaveBeenCalled();
  });

  it("deletes the receipt, booking and only its own linked calendar blocks", async () => {
    existingBooking();
    expect((await deleteBooking(new Request("http://localhost"), params())).status).toBe(200);
    expect(mocks.db.receipt.deleteMany).toHaveBeenCalledWith({ where: { offlineBookingId: booking.id } });
    expect(mocks.db.offlineBooking.delete).toHaveBeenCalledWith({ where: { id: booking.id } });
    expect(mocks.db.availabilityBlock.deleteMany).toHaveBeenCalledWith({ where: {
      id: { in: blocks.map((block) => block.id) }, listingId: booking.listingId, kind: "BOOKING",
    } });
  });
});

describe("manual guest documents are admin-only", () => {
  it.each([null, { user: { id: "guest-account", isAdmin: false } }])(
    "rejects unauthorized uploads, reads and metadata changes before touching the database",
    async (session) => {
      mocks.auth.mockResolvedValue(session);
      expect((await createBooking(jsonRequest(createInput))).status).toBe(403);
      expect((await PATCH(jsonRequest({ guestDetails: [] }), params())).status).toBe(403);
      expect((await uploadId(uploadRequest(), params())).status).toBe(403);
      expect((await readManualId(new Request("http://localhost"), docParams())).status).toBe(403);
      expect((await readGuestId(new Request("http://localhost"), docParams())).status).toBe(403);
      expect(mocks.db.$transaction).not.toHaveBeenCalled();
      expect(mocks.db.offlineBookingGuest.findUnique).not.toHaveBeenCalled();
      expect(mocks.db.bookingGuest.findUnique).not.toHaveBeenCalled();
      expect(mocks.db.offlineBookingGuestDocument.findUnique).not.toHaveBeenCalled();
      expect(mocks.db.bookingGuestDocument.findUnique).not.toHaveBeenCalled();
    }
  );
});

describe("manual booking guest metadata", () => {
  it("creates supplied guest names atomically with the booking, not the availability block", async () => {
    const response = await createBooking(jsonRequest({
      ...createInput, guestDetails: [{ position: 0, name: "Old name" }, { position: 1, name: "Companion" }],
    }));
    expect(response.status).toBe(201);
    expect(mocks.db.offlineBooking.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        guestName: "Primary Guest",
        guestDetails: { create: [{ position: 0, name: "Primary Guest" }, { position: 1, name: "Companion" }] },
      }),
    }));
    expect(mocks.db.availabilityBlock.create.mock.calls[0][0].data).not.toHaveProperty("guestDetails");
    expect(mocks.db.receipt.create).toHaveBeenCalledOnce();
  });

  it("keeps older clients working without companion names or IDs", async () => {
    expect((await createBooking(jsonRequest(createInput))).status).toBe(201);
    expect(mocks.db.offlineBooking.create.mock.calls[0][0].data.guestDetails).toEqual({
      create: [{ position: 0, name: "Primary Guest" }],
    });
  });

  it("rejects invalid guest positions before creating or blocking dates", async () => {
    const response = await createBooking(jsonRequest({
      ...createInput, guestDetails: [{ position: 2, name: "Outside count" }],
    }));
    expect(response.status).toBe(400);
    expect(mocks.db.availabilityBlock.create).not.toHaveBeenCalled();
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });

  it("does not unblock a booking when cancellation includes an invalid guest reduction", async () => {
    mocks.db.offlineBookingGuest.findMany.mockResolvedValue([document]);
    const response = await PATCH(jsonRequest({
      status: "CANCELLED", guests: 1, guestDetails: [{ position: 0, name: "Primary Guest" }],
    }), params());
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("Remove a guest's ID");
    expect(mocks.db.availabilityBlock.deleteMany).not.toHaveBeenCalled();
    expect(mocks.db.receipt.update).not.toHaveBeenCalled();
  });

  it("only clears an explicitly owned ID before deleting a removed guest", async () => {
    mocks.db.offlineBookingGuest.findMany.mockResolvedValue([document]);
    const response = await PATCH(jsonRequest({
      guests: 1, guestDetails: [{ position: 0, name: "Primary Guest" }], removeDocumentIds: [document.id],
    }), params());
    expect(response.status).toBe(200);
    expect(mocks.db.offlineBookingGuest.updateMany).toHaveBeenCalledWith({
      where: { bookingId: booking.id, id: { in: [document.id] } },
      data: { docData: null, docMime: null, docName: null, docSize: 0 },
    });
    expect(mocks.db.offlineBookingGuest.deleteMany).toHaveBeenCalledWith({
      where: { bookingId: booking.id, position: { notIn: [0] } },
    });
    expect(mocks.db.offlineBookingGuest.updateMany.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.db.offlineBookingGuest.deleteMany.mock.invocationCallOrder[0]);
  });

  it("requires every attachment to be removed before removing a guest", async () => {
    mocks.db.offlineBookingGuest.findMany.mockResolvedValue([{ ...document, documents: [attachment] }]);
    const request = { guests: 1, guestDetails: [{ position: 0, name: "Primary Guest" }] };
    expect((await PATCH(jsonRequest({ ...request, removeDocumentIds: [document.id] }), params())).status).toBe(400);
    expect(mocks.db.offlineBookingGuestDocument.deleteMany).not.toHaveBeenCalled();
    expect((await PATCH(jsonRequest({ ...request, removeDocumentIds: [document.id, attachment.id] }), params())).status).toBe(200);
    expect(mocks.db.offlineBookingGuestDocument.deleteMany).toHaveBeenCalledWith({
      where: { guest: { bookingId: booking.id }, id: { in: [document.id, attachment.id] } },
    });
  });

  it("rejects removing another booking's ID without clearing any documents", async () => {
    mocks.db.offlineBookingGuest.findMany.mockResolvedValue([document]);
    const response = await PATCH(jsonRequest({ removeDocumentIds: ["another-booking-doc"] }), params());
    expect(response.status).toBe(400);
    expect(mocks.db.offlineBookingGuest.updateMany).not.toHaveBeenCalled();
    expect(mocks.db.offlineBookingGuest.deleteMany).not.toHaveBeenCalled();
  });

  it("checks the locked booking's current guest count rather than a stale pre-edit snapshot", async () => {
    mocks.db.offlineBooking.update.mockResolvedValueOnce({ ...booking, guests: 1 });
    const response = await PATCH(jsonRequest({ guestDetails: [{ position: 1, name: "No longer included" }] }), params());
    expect(response.status).toBe(400);
    expect(mocks.db.offlineBookingGuest.upsert).not.toHaveBeenCalled();
  });

  it("still releases the calendar block after a valid cancellation", async () => {
    expect((await PATCH(jsonRequest({ status: "CANCELLED" }), params())).status).toBe(200);
    expect(mocks.db.availabilityBlock.deleteMany).toHaveBeenCalledWith({ where: { id: booking.blockId } });
    expect(mocks.db.$transaction.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.db.availabilityBlock.deleteMany.mock.invocationCallOrder[0]);
  });
});

describe("manual per-guest uploads", () => {
  it("appends an attachment without replacing the guest's legacy file and returns metadata only", async () => {
    const response = await uploadId(uploadRequest(), params());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ doc: { ...attachment, position: 1, name: "Companion Guest" } });
    const query = mocks.db.offlineBookingGuest.upsert.mock.calls[0][0];
    expect(query.where).toEqual({ bookingId_position: { bookingId: booking.id, position: 1 } });
    expect(query.create.docData).toBeUndefined();
    expect(query.update.docData).toBeUndefined();
    expect(query.select.docData).toBeUndefined();
    const fileQuery = mocks.db.offlineBookingGuestDocument.upsert.mock.calls[0][0];
    expect(fileQuery.create.docData).toBeInstanceOf(Uint8Array);
    expect(fileQuery.create.docMime).toBe("application/pdf");
    expect(fileQuery.update).toEqual({});
    expect(fileQuery.select.docData).toBeUndefined();
    expect(mocks.db.offlineBooking.update.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.db.offlineBookingGuest.upsert.mock.invocationCallOrder[0]);
  });

  it("uses the current primary name while creating distinct attachments for the same guest", async () => {
    await uploadId(uploadRequest(0), params());
    await uploadId(uploadRequest(0), params());
    expect(mocks.db.offlineBookingGuest.upsert).toHaveBeenCalledTimes(2);
    for (const [query] of mocks.db.offlineBookingGuest.upsert.mock.calls) {
      expect(query.where).toEqual({ bookingId_position: { bookingId: booking.id, position: 0 } });
      expect(query.create.name).toBe("Primary Guest");
      expect(query.update.name).toBe("Primary Guest");
    }
    const [first, second] = mocks.db.offlineBookingGuestDocument.upsert.mock.calls;
    expect(first[0].where.guestId_uploadId.guestId).toBe(second[0].where.guestId_uploadId.guestId);
    expect(first[0].where.guestId_uploadId.uploadId).not.toBe(second[0].where.guestId_uploadId.uploadId);
  });

  it("uses the same document key when a lost response is retried", async () => {
    const key = crypto.randomUUID();
    expect((await uploadId(uploadRequest(1, pdf(), key), params())).status).toBe(200);
    expect((await uploadId(uploadRequest(1, pdf(), key), params())).status).toBe(200);
    const [first, second] = mocks.db.offlineBookingGuestDocument.upsert.mock.calls;
    expect(first[0].where).toEqual(second[0].where);
  });

  it("rejects a forged file before opening a write transaction", async () => {
    const fake = new File(["not a PDF"], "forged.pdf", { type: "application/pdf" });
    expect((await uploadId(uploadRequest(1, fake), params())).status).toBe(400);
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });

  it("rejects an upload after the guest count has been reduced", async () => {
    mocks.db.offlineBooking.update.mockResolvedValueOnce({ guests: 1, guestName: booking.guestName });
    expect((await uploadId(uploadRequest(1), params())).status).toBe(400);
    expect(mocks.db.offlineBookingGuest.upsert).not.toHaveBeenCalled();
  });

  it("returns 404 without storing bytes if the booking has been deleted", async () => {
    mocks.db.offlineBooking.update.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("Missing", {
      code: "P2025", clientVersion: "test",
    }));
    expect((await uploadId(uploadRequest(), params())).status).toBe(404);
    expect(mocks.db.offlineBookingGuest.upsert).not.toHaveBeenCalled();
  });
});

describe("private ID reading", () => {
  it("streams new child attachments without reading the legacy guest row", async () => {
    const content = { docData: new Uint8Array([37, 80, 68, 70, 45]), docMime: "application/pdf", docName: "back.pdf" };
    mocks.db.offlineBookingGuestDocument.findUnique.mockResolvedValue(content);
    mocks.db.bookingGuestDocument.findUnique.mockResolvedValue(content);
    for (const read of [readManualId, readGuestId]) {
      const response = await read(new Request("http://localhost"), docParams());
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store, private");
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(content.docData);
    }
    expect(mocks.db.offlineBookingGuest.findUnique).not.toHaveBeenCalled();
    expect(mocks.db.bookingGuest.findUnique).not.toHaveBeenCalled();
  });
  it("streams only through the authenticated private endpoint, including existing online IDs", async () => {
    const content = { docData: new Uint8Array([37, 80, 68, 70, 45]), docMime: "application/pdf", docName: "sample.pdf" };
    mocks.db.offlineBookingGuest.findUnique.mockResolvedValue(content);
    mocks.db.bookingGuest.findUnique.mockResolvedValue(content);
    for (const read of [readManualId, readGuestId]) {
      const response = await read(new Request("http://localhost"), docParams());
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store, private");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(content.docData);
    }
  });

  it("returns 404 for absent or removed manual IDs", async () => {
    expect((await readManualId(new Request("http://localhost"), docParams())).status).toBe(404);
    mocks.db.offlineBookingGuest.findUnique.mockResolvedValue({ docData: null, docMime: null, docName: null });
    expect((await readManualId(new Request("http://localhost"), docParams())).status).toBe(404);
  });
});
