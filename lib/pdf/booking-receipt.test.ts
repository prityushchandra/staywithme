import { renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it, vi } from "vitest";
import { BookingReceiptPdf, type BookingReceiptData } from "./booking-receipt";

vi.mock("@/lib/receipt-fonts", () => ({ RECEIPT_FONT: "Helvetica", registerReceiptFonts: () => {} }));

const data: BookingReceiptData = {
  number: "SWM-TEST-1", createdAt: new Date("2026-11-01"), guestName: "Example Guest", guestPhone: null,
  flat: "Example flat", city: "Mumbai", checkIn: new Date("2027-01-01"), checkOut: new Date("2027-01-03"),
  checkInTime: "2:00 PM", checkOutTime: "11:00 AM", nights: 2, guests: 1,
  totalPrice: 1234500, amountPaid: 1000000, due: 234500, source: "OFFLINE",
  policyTitle: "Example policy", policyDescription: "Contact the host.", whatsappNumber: "Not supplied",
};

async function readReceipt(input: BookingReceiptData) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const buffer = await renderToBuffer(BookingReceiptPdf(input));
  const task = getDocument({ data: new Uint8Array(buffer), useSystemFonts: true });
  try {
    const pdf = await task.promise;
    const pages = [];
    for (let index = 1; index <= pdf.numPages; index++) {
      const page = await pdf.getPage(index);
      const content = await page.getTextContent();
      pages.push(content.items.flatMap((item) => "str" in item ? [item.str] : []).join(" "));
    }
    return { pages: pdf.numPages, text: pages.join(" ").replace(/\s+/g, " ") };
  } finally {
    await task.destroy();
  }
}

describe("booking receipt date ranges", () => {
  it("preserves the existing single-range receipt", async () => {
    const { text } = await readReceipt(data);
    expect(text).toContain("2 nights");
    expect(text).toContain("Fri, 1 Jan 2027");
    expect(text).toContain("Sun, 3 Jan 2027");
    expect(text).toContain("12,345");
    expect(text).not.toContain("Stay 2");
  });

  it("prints every range across pages with combined nights and only one final total", async () => {
    const dateRanges = Array.from({ length: 12 }, (_, index) => ({
      checkIn: new Date(Date.UTC(2027, 0, index * 4 + 1)), checkOut: new Date(Date.UTC(2027, 0, index * 4 + 3)),
    }));
    const { pages, text } = await readReceipt({ ...data, dateRanges, checkOut: dateRanges[11].checkOut, nights: 46 });
    expect(pages).toBeGreaterThan(1);
    for (const [index, stay] of dateRanges.entries()) {
      expect(text).toContain(`Stay ${index + 1}`);
      for (const date of [stay.checkIn, stay.checkOut]) expect(text).toContain(date.toLocaleDateString("en-GB", {
        weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
      }));
    }
    expect(text).toContain("24 nights total");
    expect(text.match(/12,345/g)).toHaveLength(1);
    expect(text).toContain("10,000");
    expect(text).toContain("2,345");
  });
});
