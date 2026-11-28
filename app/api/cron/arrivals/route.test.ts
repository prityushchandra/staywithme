import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";
const mocks = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@/lib/arrival-reminders", () => ({ runArrivalReminders: mocks.run }));
beforeEach(() => { vi.resetAllMocks(); vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("CRON_SECRET", "synthetic-cron-secret"); mocks.run.mockResolvedValue({ sent: 1, skipped: 0, expired: 0, failed: 0, due: true }); });
afterEach(() => vi.unstubAllEnvs());
describe("arrival scheduler authorization", () => {
  it("rejects unconfigured or unauthorized production runs before sending", async () => {
    expect((await GET(new Request("https://staywithme.co.in/api/cron/arrivals"))).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(new Request("https://staywithme.co.in/api/cron/arrivals"))).status).toBe(503);
    expect(mocks.run).not.toHaveBeenCalled();
  });
  it("accepts the Vercel bearer credential and reports partial delivery failures", async () => {
    const request = () => new Request("https://staywithme.co.in/api/cron/arrivals", { headers: { authorization: "Bearer synthetic-cron-secret" } });
    expect((await GET(request())).status).toBe(200);
    mocks.run.mockResolvedValue({ sent: 0, skipped: 0, expired: 0, failed: 1, due: true });
    const response = await GET(request());
    expect(response.status).toBe(502); expect(await response.json()).toMatchObject({ ok: false, failed: 1 });
  });
});
