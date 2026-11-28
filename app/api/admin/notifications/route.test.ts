import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), admin: vi.fn(), register: vi.fn(), test: vi.fn(), subscription: { findFirst: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
}));
vi.mock("@/lib/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/db", () => ({ prisma: { user: { findFirst: mocks.admin }, adminPushSubscription: mocks.subscription } }));
vi.mock("@/lib/admin-push", async (original) => ({ ...await original<typeof import("@/lib/admin-push")>(), registerAdminPush: mocks.register, sendAdminPushTest: mocks.test }));
const device = { id: "device", userId: "admin", endpoint: "https://web.push.apple.com/synthetic", auth: "private-auth", p256dh: "device-key", arrivalReminders: false, lastTestSentAt: null };
const request = (body: object) => new Request("https://staywithme.co.in/api/admin/notifications", { method: "POST", body: JSON.stringify(body) });
beforeEach(() => {
  vi.resetAllMocks(); mocks.auth.mockResolvedValue({ user: { id: "admin", isAdmin: true } }); mocks.admin.mockResolvedValue({ id: "admin" });
  mocks.subscription.findFirst.mockResolvedValue(device); mocks.subscription.update.mockResolvedValue({ ...device, arrivalReminders: true });
  mocks.test.mockResolvedValue({ ...device, lastTestSentAt: new Date() });
});

describe("admin notification controls", () => {
  it.each([null, { user: { id: "guest", isAdmin: false } }])("rejects non-admin users", async (session) => {
    mocks.auth.mockResolvedValue(session);
    expect((await POST(request({ action: "test", id: "device" }))).status).toBe(403);
    expect(mocks.test).not.toHaveBeenCalled();
  });
  it("rejects a suspended or revoked admin despite an old session claim", async () => {
    mocks.admin.mockResolvedValue(null);
    expect((await POST(request({ action: "test", id: "device" }))).status).toBe(403);
  });
  it("requires a successful test and the device owner before enabling reminders", async () => {
    expect((await POST(request({ action: "confirm-test", id: "device" }))).status).toBe(400);
    mocks.subscription.findFirst.mockResolvedValue(null);
    expect((await POST(request({ action: "confirm-test", id: "other-device" }))).status).toBe(404);
    expect(mocks.subscription.update).not.toHaveBeenCalled();
  });
  it("enables only the account's tested device after explicit confirmation", async () => {
    mocks.subscription.findFirst.mockResolvedValue({ ...device, lastTestSentAt: new Date() });
    expect((await POST(request({ action: "confirm-test", id: "device" }))).status).toBe(200);
    expect(mocks.subscription.update).toHaveBeenCalledWith({ where: { id: "device", userId: "admin" }, data: { arrivalReminders: true, testConfirmedAt: expect.any(Date) } });
  });
  it("reports acceptance, not delivery, and never returns push encryption keys", async () => {
    const response = await POST(request({ action: "test", id: "device" }));
    expect(await response.json()).toEqual({ accepted: true, subscription: { id: "device", endpoint: device.endpoint, arrivalReminders: false, lastTestSentAt: expect.any(String) } });
  });
  it("only removes the current account's device", async () => {
    expect((await POST(request({ action: "disable", id: "device" }))).status).toBe(200);
    expect(mocks.subscription.deleteMany).toHaveBeenCalledWith({ where: { id: "device", userId: "admin" } });
  });
});
