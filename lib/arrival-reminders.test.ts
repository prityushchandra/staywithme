import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runArrivalReminders } from "./arrival-reminders";
import { PushNotificationError } from "./admin-push";

const mocks = vi.hoisted(() => ({
  send: vi.fn(), db: {
    adminPushSubscription: { findMany: vi.fn(), deleteMany: vi.fn() },
    arrivalPushDelivery: { createMany: vi.fn(), updateMany: vi.fn() },
    booking: { findMany: vi.fn() }, offlineBooking: { findMany: vi.fn() },
  },
}));
vi.mock("./db", () => ({ prisma: mocks.db }));
vi.mock("./admin-push", async (original) => ({ ...await original<typeof import("./admin-push")>(), deliverAdminPush: mocks.send }));
const booking = { id: "guest-stay", listingId: "flat", checkIn: new Date("2027-01-01T00:00:00Z"), guests: 2, listing: { title: "Example", flatNumber: "G1601", block: "G", checkInTime: "2:00 PM" } };
beforeEach(() => {
  vi.resetAllMocks(); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-31T05:30:00Z"));
  mocks.db.adminPushSubscription.findMany.mockResolvedValue([{ id: "device" }]);
  mocks.db.booking.findMany.mockResolvedValue([booking]);
  mocks.db.offlineBooking.findMany.mockResolvedValue([{ ...booking, id: "manual-stay" }]);
  mocks.db.arrivalPushDelivery.updateMany.mockResolvedValue({ count: 1 });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("11 AM India arrival reminders", () => {
  it("does not send before 11 AM IST", async () => {
    vi.setSystemTime(new Date("2026-12-31T05:29:59Z"));
    expect(await runArrivalReminders()).toMatchObject({ due: false, sent: 0 });
    expect(mocks.db.adminPushSubscription.findMany).not.toHaveBeenCalled();
  });
  it("selects tomorrow's confirmed guest and manual stays across the year boundary", async () => {
    expect(await runArrivalReminders()).toMatchObject({ sent: 2, failed: 0 });
    const where = { status: "CONFIRMED", checkIn: { gte: new Date("2027-01-01T00:00:00Z"), lt: new Date("2027-01-02T00:00:00Z") } };
    expect(mocks.db.booking.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
    expect(mocks.db.offlineBooking.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {
      status: "CONFIRMED", OR: [
        { stays: { some: { checkIn: where.checkIn } } },
        { stays: { none: {} }, checkIn: where.checkIn },
      ],
    } }));
    expect(mocks.db.adminPushSubscription.findMany).toHaveBeenCalledWith({ where: { arrivalReminders: true, testConfirmedAt: { not: null }, user: { isAdmin: true, suspended: false } } });
    expect(mocks.send).toHaveBeenCalledWith({ id: "device" }, expect.objectContaining({ url: expect.stringContaining("source=GUEST"), body: expect.stringContaining("G1601") }), 46800);
    expect(mocks.send).toHaveBeenCalledWith({ id: "device" }, expect.objectContaining({ url: expect.stringContaining("source=MANUAL") }), 46800);
  });
  it("keys a returning guest's reminder to the selected arrival day, not the booking's first stay", async () => {
    mocks.db.booking.findMany.mockResolvedValue([]);
    mocks.db.offlineBooking.findMany.mockResolvedValue([{ ...booking, id: "returning-guest", checkIn: new Date("2026-12-01T00:00:00Z") }]);
    expect(await runArrivalReminders()).toMatchObject({ sent: 1 });
    expect(mocks.db.arrivalPushDelivery.createMany).toHaveBeenCalledWith({
      data: { subscriptionId: "device", bookingKey: "manual:returning-guest", arrivalDate: new Date("2027-01-01T00:00:00Z") },
      skipDuplicates: true,
    });
    expect(mocks.send).toHaveBeenCalledWith({ id: "device" }, expect.objectContaining({
      url: expect.stringContaining("from=2027-01-01&to=2027-01-01"), tag: "arrival-manual:returning-guest-2027-01-01",
    }), 46800);
  });
  it("does not send a duplicate when another run owns or completed the delivery", async () => {
    mocks.db.arrivalPushDelivery.updateMany.mockResolvedValue({ count: 0 });
    expect(await runArrivalReminders()).toMatchObject({ skipped: 2, sent: 0 });
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("keeps scheduled notifications off when no tested device opted in", async () => {
    mocks.db.adminPushSubscription.findMany.mockResolvedValue([]);
    expect(await runArrivalReminders()).toMatchObject({ sent: 0 });
    expect(mocks.db.booking.findMany).not.toHaveBeenCalled();
  });
  it("releases a failed delivery for retry rather than recording it as sent", async () => {
    mocks.db.offlineBooking.findMany.mockResolvedValue([]);
    mocks.send.mockRejectedValue(new PushNotificationError("Unavailable", 502));
    expect(await runArrivalReminders()).toMatchObject({ failed: 1, sent: 0 });
    expect(mocks.db.arrivalPushDelivery.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({ data: { claimId: null, lockedUntil: null } }));
    expect(console.error).toHaveBeenCalled();
  });
  it("removes expired devices so subsequent schedules do not keep sending to them", async () => {
    mocks.db.offlineBooking.findMany.mockResolvedValue([]);
    mocks.send.mockRejectedValue(new PushNotificationError("Expired", 410));
    expect(await runArrivalReminders()).toMatchObject({ expired: 1, failed: 0, sent: 0 });
    expect(mocks.db.adminPushSubscription.deleteMany).toHaveBeenCalledWith({ where: { id: "device" } });
  });
});
