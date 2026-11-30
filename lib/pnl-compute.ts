import type { PnlListingMonth } from "./pnl";
import { EXPENSE_TYPES, type ExpenseType } from "./expenses";

// Pure P&L aggregation (no DB) so the admin page and the Excel export produce
// identical numbers. All money is in paise.

export interface PnlSummary {
  revenueDirect: number;
  revenueOffline: number;
  revenueOnline: number;
  revenueTotal: number;
  nightsDirect: number;
  nightsOffline: number;
  nightsOnline: number;
  nightsTotal: number;
  // Costs, split the way they were recorded. `rent` is pulled out because it
  // dwarfs the rest and is the one people look for; `expenseByType` carries the
  // full split including rent, so nothing is lost. Only RUNNING expenses are in
  // here — see `setup` below.
  rent: number;
  expenseByType: Record<ExpenseType, number>;
  // Every recorded expense that isn't rent. Staff pay is NOT in here — it comes
  // from payroll, not the expense book, and is reported on its own.
  expenseOther: number;
  staff: number;
  expenseTotal: number;
  // One-off setup spend (furniture, deposits, the first fit-out). Reported so it
  // doesn't vanish, but deliberately OUTSIDE expenseTotal and profit: it buys an
  // asset that earns across every month, so charging it to the single month it
  // was paid would make that month look ruinous and every later one too good.
  setup: number;
  profit: number;
  margin: number; // profit / revenue, as a percentage (0 when no revenue)
  unbookedDays: number;
  dots: number;
}

// Revenue-channel filter used across the P&L tab. "offline" bundles our own
// direct/walk-in bookings; "online" is Airbnb; "both" is everything.
export type PnlSource = "both" | "online" | "offline";

const DAY_MS = 86_400_000;

/** UTC midnight of the day `d` falls on. */
export function floorDayUtc(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** "YYYY-MM" for a UTC timestamp. */
export function monthKeyOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * The day it currently is in India, as the UTC-midnight timestamp we key days by.
 *
 * Day counters have to roll over when the day actually ends for the host, not at
 * 05:30 their time (UTC midnight). This is what makes a date stop being sellable
 * and become a dot the moment midnight passes in India — exactly the "still free
 * at 11:55pm means the day was lost" rule.
 */
export function todayInIndia(now: Date): number {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
}

/**
 * Nights in a stay. Clamped to at least 1 so a same-day (or malformed) record
 * still counts as a booked day — a 0 would otherwise pull revenue into the
 * average daily rate with nothing to divide it by.
 */
export function stayNights(checkIn: Date, checkOut: Date): number {
  return Math.max(1, Math.round((floorDayUtc(checkOut) - floorDayUtc(checkIn)) / DAY_MS));
}

/** Every night a stay occupies, as UTC day timestamps. */
export function eachNight(checkIn: Date, checkOut: Date): number[] {
  const out: number[] = [];
  const end = floorDayUtc(checkOut);
  for (let t = floorDayUtc(checkIn); t < end; t += DAY_MS) out.push(t);
  return out;
}

/**
 * A stay split across the months it actually occupies.
 *
 * A booking is paid for once but can run over a month boundary, and each month
 * should only carry the part of the stay that happened in it — otherwise a
 * 26 Sep → 31 Oct stay reports every rupee in September and leaves October
 * looking empty. Money follows nights: a month gets the share of the total that
 * its nights represent.
 *
 * Rounding is cumulative rather than per-month, so the parts always add back up
 * to the total exactly and no paise is created or lost at a boundary.
 */
export function splitStayByMonth(
  checkIn: Date,
  checkOut: Date,
  total: number
): Map<string, { nights: number; amount: number }> {
  return splitStaysByMonth([{ checkIn, checkOut }], total);
}

export function splitStaysByMonth(
  stays: readonly { checkIn: Date; checkOut: Date }[],
  total: number
): Map<string, { nights: number; amount: number }> {
  if (!stays.length) throw new Error("At least one stay is required to allocate revenue.");
  const nightsByMonth = new Map<string, number>();
  for (const stay of stays) {
    for (const t of eachNight(stay.checkIn, stay.checkOut)) {
      const key = monthKeyOf(t);
      nightsByMonth.set(key, (nightsByMonth.get(key) ?? 0) + 1);
    }
  }

  // A same-day (or malformed) stay still counts as one night in its check-in
  // month, matching how stayNights clamps.
  if (nightsByMonth.size === 0) {
    return new Map([[monthKeyOf(floorDayUtc(stays[0].checkIn)), { nights: 1, amount: total }]]);
  }

  const totalNights = [...nightsByMonth.values()].reduce((a, b) => a + b, 0);
  const out = new Map<string, { nights: number; amount: number }>();
  let coveredNights = 0;
  let allocated = 0;
  for (const key of [...nightsByMonth.keys()].sort()) {
    const nights = nightsByMonth.get(key)!;
    coveredNights += nights;
    const upto = Math.round((total * coveredNights) / totalNights);
    out.set(key, { nights, amount: upto - allocated });
    allocated = upto;
  }
  return out;
}

/**
 * Nights per month from Airbnb reservations imported over iCal.
 *
 * Those blocks carry no money of their own — that arrives as the monthly
 * OnlineEarning figure — but they are the only record of how many nights that
 * money covered, so they supply the denominator for the online daily rate.
 * Nights land in the month they actually fall in, matching how the monthly
 * earning figure is booked. Days already covered by a booking we hold a record
 * for are skipped, so an Airbnb stay that was ALSO entered by hand isn't
 * counted twice.
 */
export function icalNightsByMonth(
  blocks: { startDate: Date; endDate: Date }[],
  recorded: Set<number>,
  windowStartMs: number,
  windowEndMs: number
): Map<string, number> {
  const out = new Map<string, number>();
  for (const b of blocks) {
    const from = Math.max(floorDayUtc(b.startDate), windowStartMs);
    const to = Math.min(floorDayUtc(b.endDate), windowEndMs);
    for (let t = from; t < to; t += DAY_MS) {
      if (recorded.has(t)) continue;
      const key = monthKeyOf(t);
      out.set(key, (out.get(key) ?? 0) + 1);
    }
  }
  return out;
}

/**
 * Count AVAILABLE (still-bookable) days for one flat in one month. See
 * availableDaysOf — this is just how many there are.
 */
export function countAvailableDays(
  monthKeyStr: string,
  blocks: { startDate: Date; endDate: Date }[],
  todayMs: number
): number {
  return availableDaysOf(monthKeyStr, blocks, todayMs).length;
}

/**
 * The AVAILABLE (still-bookable) days of one flat in one month, as day-of-month
 * numbers: days that are today-or-later and NOT covered by any
 * AvailabilityBlock — i.e. exactly the "open" days a guest could still book.
 * Past days aren't available (you can't book them), and blocked/booked days
 * aren't available, so neither is counted. A fully-blocked or fully-past month
 * yields none.
 *
 * Returned as days rather than a count so callers can spot overlap with other
 * day sets (dots) instead of adding the two and double-counting.
 *
 * Deliberately NOT the complement of booked nights: this looks forward from
 * today while nights look at the whole month, and dates blocked without a
 * booking are neither available nor booked.
 */
export function availableDaysOf(
  monthKeyStr: string,
  blocks: { startDate: Date; endDate: Date }[],
  todayMs: number
): number[] {
  const [y, m] = monthKeyStr.split("-").map(Number);
  const startMs = Math.max(Date.UTC(y, m - 1, 1), todayMs); // today onward only
  const endMs = Date.UTC(y, m, 1);

  const out: number[] = [];
  for (let t = startMs; t < endMs; t += DAY_MS) {
    const blocked = blocks.some((b) => b.startDate.getTime() <= t && t < b.endDate.getTime());
    if (!blocked) out.push(new Date(t).getUTCDate());
  }
  return out;
}

/** Revenue for the chosen channel from a summary's buckets. */
export function sourceRevenue(
  s: { revenueOnline: number; revenueOffline: number; revenueDirect: number },
  source: PnlSource
): number {
  if (source === "online") return s.revenueOnline;
  if (source === "offline") return s.revenueOffline + s.revenueDirect;
  return s.revenueOnline + s.revenueOffline + s.revenueDirect;
}

/** Booked nights for the chosen channel — the denominator of the daily rate. */
export function sourceNights(
  s: { nightsOnline: number; nightsOffline: number; nightsDirect: number },
  source: PnlSource
): number {
  if (source === "online") return s.nightsOnline;
  if (source === "offline") return s.nightsOffline + s.nightsDirect;
  return s.nightsOnline + s.nightsOffline + s.nightsDirect;
}

/**
 * Average daily rate: what a booked day actually earned, in paise.
 *
 * `null` when nothing was booked — a flat with revenue but no recorded nights
 * (e.g. an Airbnb payout entered with no calendar synced) has no meaningful
 * average, and showing 0 would read as "earned nothing" rather than "unknown".
 */
export function avgPerDay(
  s: {
    revenueOnline: number;
    revenueOffline: number;
    revenueDirect: number;
    nightsOnline: number;
    nightsOffline: number;
    nightsDirect: number;
  },
  source: PnlSource
): number | null {
  const nights = sourceNights(s, source);
  if (nights <= 0) return null;
  return Math.round(sourceRevenue(s, source) / nights);
}

/** A zeroed per-type expense bucket. Every type is present so callers can add without checking. */
export function emptyExpenseByType(): Record<ExpenseType, number> {
  return Object.fromEntries(EXPENSE_TYPES.map((t) => [t, 0])) as Record<ExpenseType, number>;
}

/**
 * Split one staff member's monthly pay across the flats it covers.
 *
 * Staff are paid a single monthly salary, not a wage per flat — that is exactly
 * what StaffMonth records — but the P&L grid is per flat per month, so the cost
 * has to be attributed somewhere. An even split is the same assumption payroll
 * already makes: the per-flat-day dock is salary ÷ (flats × 30), so a salary is
 * treated throughout as evenly divided over the flats a cleaner covers.
 *
 * Rounding is cumulative rather than per flat, so the parts add back to `pay`
 * exactly. Rounding each share on its own would shed a few paise per flat and
 * leave the P&L total quietly disagreeing with the payroll page.
 *
 * An empty flat list yields nothing — the caller is responsible for not dropping
 * pay on the floor when a month has no flats to charge it to.
 */
export function allocateStaffPay(pay: number, listingIds: string[]): Map<string, number> {
  const out = new Map<string, number>();
  if (listingIds.length === 0) return out;
  let allocated = 0;
  listingIds.forEach((id, i) => {
    const upto = Math.round((pay * (i + 1)) / listingIds.length);
    out.set(id, (out.get(id) ?? 0) + (upto - allocated));
    allocated = upto;
  });
  return out;
}

export function summarize(rows: PnlListingMonth[]): PnlSummary {
  let revenueDirect = 0;
  let revenueOffline = 0;
  let revenueOnline = 0;
  let nightsDirect = 0;
  let nightsOffline = 0;
  let nightsOnline = 0;
  let staff = 0;
  let setup = 0;
  let unbookedDays = 0;
  let dots = 0;
  const expenseByType = emptyExpenseByType();
  for (const r of rows) {
    revenueDirect += r.revenueDirect;
    revenueOffline += r.revenueOffline;
    revenueOnline += r.revenueOnline;
    nightsDirect += r.nightsDirect;
    nightsOffline += r.nightsOffline;
    nightsOnline += r.nightsOnline;
    staff += r.staff;
    setup += r.setup;
    unbookedDays += r.unbookedDays;
    dots += r.dots;
    for (const t of EXPENSE_TYPES) expenseByType[t] += r.expenseByType[t] ?? 0;
  }
  const revenueTotal = revenueDirect + revenueOffline + revenueOnline;
  const nightsTotal = nightsDirect + nightsOffline + nightsOnline;
  const rent = expenseByType.RENT;
  const expenseOther = EXPENSE_TYPES.reduce((s, t) => (t === "RENT" ? s : s + expenseByType[t]), 0);
  const expenseTotal = rent + expenseOther + staff;
  const profit = revenueTotal - expenseTotal;
  const margin = revenueTotal > 0 ? (profit / revenueTotal) * 100 : 0;
  return {
    revenueDirect,
    revenueOffline,
    revenueOnline,
    revenueTotal,
    nightsDirect,
    nightsOffline,
    nightsOnline,
    nightsTotal,
    rent,
    expenseByType,
    expenseOther,
    staff,
    expenseTotal,
    setup,
    profit,
    margin,
    unbookedDays,
    dots,
  };
}

/** Source-scoped {revenue, profit, margin, nights, avgPerDay} for a summary. Expenses are fixed. */
export function scopeSummary(
  s: PnlSummary,
  source: PnlSource
): { revenue: number; profit: number; margin: number; nights: number; avgPerDay: number | null } {
  const revenue = sourceRevenue(s, source);
  const profit = revenue - s.expenseTotal;
  const margin = revenue > 0 ? (profit / revenue) * 100 : 0;
  return { revenue, profit, margin, nights: sourceNights(s, source), avgPerDay: avgPerDay(s, source) };
}

// --- Indian financial year (April 1 – March 31) ----------------------------

/** The FY START year for a "YYYY-MM": Apr–Dec → that year, Jan–Mar → year−1. */
export function financialYearStart(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return m >= 4 ? y : y - 1;
}

/** Label like "FY 2026-27" for a FY starting in `startYear`. */
export function financialYearLabel(startYear: number): string {
  return `FY ${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

/** Distinct FY start-years present in the given months, ascending. */
export function financialYearsFromMonths(months: string[]): number[] {
  return [...new Set(months.map(financialYearStart))].sort((a, b) => a - b);
}

/** The 12 month keys of a FY, in order Apr(start) … Mar(start+1). */
export function monthsOfFinancialYear(startYear: number): string[] {
  const out: string[] = [];
  for (let k = 0; k < 12; k++) {
    const idx = (startYear * 12 + 3) + k; // April = month index 3
    const y = Math.floor(idx / 12);
    const m = (idx % 12) + 1;
    out.push(`${y}-${String(m).padStart(2, "0")}`);
  }
  return out;
}

/** Rows within a FY, optionally narrowed to a single "YYYY-MM" month. */
export function filterFinancialYear(rows: PnlListingMonth[], fyStart: number, month?: string): PnlListingMonth[] {
  return rows.filter((r) => financialYearStart(r.month) === fyStart && (!month || r.month === month));
}

export interface PnlMonthly extends PnlSummary {
  month: string;
  label: string;
}

function monthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** One summary row per month key (keeps a continuous axis even for empty months). */
export function monthlyBreakdown(rows: PnlListingMonth[], monthKeys: string[]): PnlMonthly[] {
  const byMonth = new Map<string, PnlListingMonth[]>();
  for (const r of rows) {
    const list = byMonth.get(r.month);
    if (list) list.push(r);
    else byMonth.set(r.month, [r]);
  }
  return monthKeys.map((month) => ({ month, label: monthLabel(month), ...summarize(byMonth.get(month) ?? []) }));
}

export interface PnlPerFlat extends PnlSummary {
  listingId: string;
  label: string;
}

export function perFlatBreakdown(rows: PnlListingMonth[]): PnlPerFlat[] {
  const byFlat = new Map<string, { label: string; rows: PnlListingMonth[] }>();
  for (const r of rows) {
    const e = byFlat.get(r.listingId) ?? { label: r.label, rows: [] };
    e.rows.push(r);
    byFlat.set(r.listingId, e);
  }
  return [...byFlat.entries()]
    .map(([listingId, { label, rows: rs }]) => ({ listingId, label, ...summarize(rs) }))
    .sort((a, b) => b.profit - a.profit);
}
