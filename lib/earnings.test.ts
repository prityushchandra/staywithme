import { beforeEach, describe, expect, it, vi } from "vitest";
import { getEarnings } from "./earnings";
import type { PnlData, PnlListingMonth } from "./pnl";
import { emptyExpenseByType } from "./pnl-compute";

const mocks = vi.hoisted(() => ({ pnl: vi.fn(), guestCount: vi.fn(), manualCount: vi.fn() }));
vi.mock("@/lib/pnl", () => ({ getPnlData: mocks.pnl }));
vi.mock("@/lib/db", () => ({ prisma: { booking: { count: mocks.guestCount }, offlineBooking: { count: mocks.manualCount } } }));

function row(month: string, direct: number, offline: number, online: number): PnlListingMonth {
  return {
    listingId: "flat", label: "Example flat", month, year: Number(month.slice(0, 4)), monthIndex: Number(month.slice(5)) - 1,
    revenueDirect: direct, revenueOffline: offline, revenueOnline: online,
    nightsDirect: 0, nightsOffline: 0, nightsOnline: 0, expenseByType: emptyExpenseByType(),
    staff: 0, setup: 0, unbookedDays: 0, dots: 0,
  };
}
function pnl(currentMonth: string, rows: PnlListingMonth[]): PnlData {
  return { currentMonth, rows, months: [...new Set(rows.map((item) => item.month))], years: [], flats: [] };
}

beforeEach(() => { vi.resetAllMocks(); mocks.guestCount.mockResolvedValue(2); mocks.manualCount.mockResolvedValue(3); });

describe("dashboard revenue matches P&L", () => {
  it("uses allocated P&L revenue including monthly Airbnb entries, without counting entries as bookings", async () => {
    mocks.pnl.mockResolvedValue(pnl("2026-11", [row("2026-10", 12000, 3000, 5000), row("2026-11", 4000, 9000, 7000)]));
    expect(await getEarnings()).toEqual({ totalPaise: 40000, thisMonthPaise: 20000, thisYearPaise: 40000, financialYear: "FY 2026-27", bookingsCount: 5 });
    expect(mocks.guestCount).toHaveBeenCalledWith({ where: { status: "CONFIRMED" } });
    expect(mocks.manualCount).toHaveBeenCalledWith({ where: { status: "CONFIRMED" } });
  });
  it("uses the P&L India month and April-to-March year, not the server's UTC calendar year", async () => {
    mocks.pnl.mockResolvedValue(pnl("2027-03", [row("2026-03", 100, 0, 0), row("2026-04", 200, 0, 0), row("2027-03", 300, 0, 0), row("2027-04", 400, 0, 0)]));
    expect(await getEarnings()).toMatchObject({ totalPaise: 1000, thisMonthPaise: 300, thisYearPaise: 500, financialYear: "FY 2026-27" });
  });
  it("does not retain an old financial total after a new P&L entry", async () => {
    mocks.pnl.mockResolvedValueOnce(pnl("2026-11", [])).mockResolvedValueOnce(pnl("2026-11", [row("2026-11", 0, 0, 45000)]));
    expect((await getEarnings()).thisMonthPaise).toBe(0);
    expect((await getEarnings()).thisMonthPaise).toBe(45000);
  });
});
