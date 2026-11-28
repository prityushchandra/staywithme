import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPlatformOverview, getTrafficMetrics } from "./admin-analytics";

const db = vi.hoisted(() => ({
  user: { count: vi.fn() }, listing: { groupBy: vi.fn(), count: vi.fn() },
  analyticsEvent: { groupBy: vi.fn() }, wishlist: { count: vi.fn() }, $queryRaw: vi.fn(),
}));
vi.mock("./db", () => ({ prisma: db }));
vi.mock("./memo", () => ({ memo: (_key: string, _ttl: number, load: () => Promise<unknown>) => load() }));
beforeEach(() => vi.resetAllMocks());

describe("dashboard metric definitions", () => {
  it("counts active wishlist entries and publicly visible listings instead of cumulative adds or hidden published listings", async () => {
    db.user.count.mockResolvedValueOnce(12).mockResolvedValueOnce(3);
    db.listing.groupBy.mockResolvedValue([{ status: "PUBLISHED", _count: 4 }, { status: "PENDING", _count: 1 }]);
    db.listing.count.mockResolvedValue(2);
    db.wishlist.count.mockResolvedValue(3);
    db.analyticsEvent.groupBy.mockResolvedValue([{ type: "VIEW", _count: 50 }, { type: "WHATSAPP_CLICK", _count: 8 }, { type: "WISHLIST_ADD", _count: 90 }]);
    expect(await getPlatformOverview()).toMatchObject({ users: 12, hosts: 3, totalListings: 5, liveListings: 2, views: 50, whatsappClicks: 8, saves: 3 });
    expect(db.listing.count).toHaveBeenCalledWith({ where: { status: "PUBLISHED", isVisible: true } });
  });
  it("computes the signed-in share from tracked browsers, not unrelated registered accounts", async () => {
    db.$queryRaw.mockResolvedValue([{ uniqueVisitors: 20, visits: 50, unique24h: 2, unique7d: 8, unique30d: 15, signedInVisitors: 5 }]);
    expect(await getTrafficMetrics()).toMatchObject({ uniqueVisitors: 20, visits: 50, signedInVisitors: 5, signedInShare: 25 });
    expect(db.user.count).not.toHaveBeenCalled();
  });
  it("reports zero rather than an invalid percentage when no visits have been recorded", async () => {
    db.$queryRaw.mockResolvedValue([{ uniqueVisitors: 0, visits: 0, unique24h: 0, unique7d: 0, unique30d: 0, signedInVisitors: 0 }]);
    expect((await getTrafficMetrics()).signedInShare).toBe(0);
  });
});
