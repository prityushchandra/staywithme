import { prisma } from "@/lib/db";
import { getPnlData } from "@/lib/pnl";
import { filterFinancialYear, financialYearLabel, financialYearStart, sourceRevenue } from "@/lib/pnl-compute";

export interface EarningsData {
  totalPaise: number;
  thisMonthPaise: number;
  thisYearPaise: number;
  bookingsCount: number;
  financialYear: string;
}

export async function getEarnings(): Promise<EarningsData> {
  const [pnl, guestCount, manualCount] = await Promise.all([
    getPnlData(),
    prisma.booking.count({ where: { status: "CONFIRMED" } }),
    prisma.offlineBooking.count({ where: { status: "CONFIRMED" } }),
  ]);
  const fy = financialYearStart(pnl.currentMonth);
  const revenue = (rows: typeof pnl.rows) => rows.reduce((total, row) => total + sourceRevenue(row, "both"), 0);
  return {
    totalPaise: revenue(pnl.rows),
    thisMonthPaise: revenue(pnl.rows.filter((row) => row.month === pnl.currentMonth)),
    thisYearPaise: revenue(filterFinancialYear(pnl.rows, fy)),
    financialYear: financialYearLabel(fy),
    bookingsCount: guestCount + manualCount,
  };
}
