import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deliverAdminPush, pushSubscriptionSchema, sendAdminPushTest } from "./admin-push";

const mocks = vi.hoisted(() => {
  class ProviderError extends Error { constructor(readonly statusCode: number) { super("Provider rejected notification"); } }
  return { ProviderError, send: vi.fn(), subscription: { findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn(), deleteMany: vi.fn() } };
});
vi.mock("web-push", () => ({ default: { sendNotification: mocks.send, WebPushError: mocks.ProviderError } }));
vi.mock("./db", () => ({ prisma: { adminPushSubscription: mocks.subscription } }));

const subscription = { id: "device", userId: "admin", endpoint: "https://web.push.apple.com/synthetic", p256dh: "public-key", auth: "auth-key", arrivalReminders: false, lastTestSentAt: null };
const message = { title: "Test", body: "Synthetic notification", url: "/admin/notifications", tag: "test" };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("VAPID_PUBLIC_KEY", "synthetic-public-key"); vi.stubEnv("VAPID_PRIVATE_KEY", "synthetic-private-key");
  mocks.subscription.findFirst.mockResolvedValue(subscription);
  mocks.subscription.updateMany.mockResolvedValue({ count: 1 });
  mocks.subscription.update.mockResolvedValue(subscription);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("admin push test delivery", () => {
  it.each(["http://127.0.0.1/private", "https://web.push.apple.com.attacker.test/send", "https://web.push.apple.com:444/send"])("rejects unsafe push destinations: %s", (endpoint) => {
    expect(pushSubscriptionSchema.safeParse({ endpoint, keys: { p256dh: Buffer.alloc(65).toString("base64url"), auth: Buffer.alloc(16).toString("base64url") } }).success).toBe(false);
  });
  it("requires ownership and rate-limits repeated tests before sending", async () => {
    mocks.subscription.findFirst.mockResolvedValueOnce(null);
    await expect(sendAdminPushTest("other-admin", "device")).rejects.toMatchObject({ status: 404 });
    mocks.subscription.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(sendAdminPushTest("admin", "device")).rejects.toMatchObject({ status: 429 });
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("records push-service acceptance without automatically enabling reminders", async () => {
    await sendAdminPushTest("admin", "device");
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ endpoint: subscription.endpoint }), expect.stringContaining("test notification"), expect.objectContaining({ TTL: 300, timeout: 10000 }));
    expect(mocks.subscription.update).toHaveBeenCalledWith({ where: { id: "device", userId: "admin" }, data: { lastTestSentAt: expect.any(Date) } });
  });
  it.each([404, 410])("removes a revoked subscription after provider status %i", async (status) => {
    mocks.send.mockRejectedValue(new mocks.ProviderError(status));
    await expect(sendAdminPushTest("admin", "device")).rejects.toMatchObject({ status: 410 });
    expect(mocks.subscription.deleteMany).toHaveBeenCalledWith({ where: { id: "device", userId: "admin" } });
    expect(mocks.subscription.update).not.toHaveBeenCalled();
  });
  it("does not report a provider failure as a successful test", async () => {
    mocks.send.mockRejectedValue(new mocks.ProviderError(503));
    await expect(sendAdminPushTest("admin", "device")).rejects.toMatchObject({ status: 502 });
    expect(mocks.subscription.update).not.toHaveBeenCalled();
    expect(mocks.subscription.deleteMany).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });
  it("fails explicitly when the push signing keys are missing", async () => {
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    await expect(deliverAdminPush(subscription, message, 300)).rejects.toMatchObject({ status: 503 });
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
