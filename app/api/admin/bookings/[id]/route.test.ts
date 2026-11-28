import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH } from "./route";
import { BookingEditError } from "@/lib/admin-booking-edit";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), booking: vi.fn(), reconcile: vi.fn(), edit: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/db", () => ({ prisma: { booking: { findUnique: mocks.booking } } }));
vi.mock("@/lib/online-bookings", () => ({
  reconcileBookingPayment: mocks.reconcile, approveOnlineBooking: vi.fn(), rejectOnlineBooking: vi.fn(),
}));
vi.mock("@/lib/bookings", () => ({ confirmBooking: vi.fn(), cancelBooking: vi.fn() }));
vi.mock("@/lib/admin-booking-edit", async (original) => ({
  ...await original<typeof import("@/lib/admin-booking-edit")>(), editGuestBooking: mocks.edit,
}));
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));
vi.mock("@/lib/memo", () => ({ clearMemo: vi.fn() }));

const request = (body: unknown = { action: "reconcile" }) => new Request("https://example.test/api/admin/bookings/synthetic", {
  method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const params = () => ({ params: Promise.resolve({ id: "synthetic" }) });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ user: { isAdmin: true } });
  mocks.booking.mockResolvedValue({ guestId: "owner", source: "ONLINE" });
  mocks.reconcile.mockResolvedValue({ ok: true, paid: true });
});
afterEach(() => vi.restoreAllMocks());

describe("admin guest booking edit endpoint", () => {
  const edit = {
    action: "edit", updatedAt: "2026-11-20T10:00:00.000Z", listingId: "new-flat",
    checkIn: "2026-12-01", checkOut: "2026-12-03", guests: 2,
    contactPhone: null, reasonForVisit: null, adminNote: null,
  };

  it("only lets admins submit a stay change", async () => {
    mocks.auth.mockResolvedValue({ user: { isAdmin: false } });
    expect((await PATCH(request(edit), params())).status).toBe(403);
    expect(mocks.edit).not.toHaveBeenCalled();
    mocks.auth.mockResolvedValue({ user: { isAdmin: true } });
    mocks.edit.mockResolvedValue({ id: "synthetic", listingId: "new-flat" });
    expect((await PATCH(request(edit), params())).status).toBe(200);
    expect(mocks.edit).toHaveBeenCalledWith("synthetic", edit);
  });

  it("returns the conflict without treating the move as saved", async () => {
    mocks.edit.mockRejectedValue(new BookingEditError("Destination occupied.", 409));
    const response = await PATCH(request(edit), params());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "Destination occupied." });
  });

  it("rejects payment field injection without invoking the updater", async () => {
    expect((await PATCH(request({ ...edit, amountPaid: 0 }), params())).status).toBe(400);
    expect(mocks.edit).not.toHaveBeenCalled();
  });
});

describe("admin payment recovery", () => {
  it.each([null, { user: { id: "guest", isAdmin: false } }])("requires an admin session", async (session) => {
    mocks.auth.mockResolvedValue(session);
    expect((await PATCH(request(), params())).status).toBe(403);
    expect(mocks.booking).not.toHaveBeenCalled();
    expect(mocks.reconcile).not.toHaveBeenCalled();
  });

  it("uses the booking owner from the database, not the caller's identity", async () => {
    expect((await PATCH(request(), params())).status).toBe(200);
    expect(mocks.reconcile).toHaveBeenCalledWith("synthetic", "owner");
  });

  it("refuses a non-online booking", async () => {
    mocks.booking.mockResolvedValue({ guestId: "owner", source: "WHATSAPP" });
    expect((await PATCH(request(), params())).status).toBe(404);
    expect(mocks.reconcile).not.toHaveBeenCalled();
  });

  it("surfaces a provider outage instead of returning an unpaid success", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.reconcile.mockRejectedValue(new Error("Provider unavailable"));
    const response = await PATCH(request(), params());
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("do not request another payment") });
    expect(log).toHaveBeenCalledOnce();
  });
});
