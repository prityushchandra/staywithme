"use client";

import { useId, useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatINR } from "@/lib/pricing";
import { BookingStayFields, type BookingListingOption } from "./booking-stay-fields";

export type GuestBookingEditData = {
  id: string;
  listingId: string;
  blockId: string | null;
  updatedAt: string;
  guestName: string;
  checkIn: string;
  checkOut: string;
  guests: number;
  contactPhone: string | null;
  reasonForVisit: string | null;
  adminNote: string | null;
  totalAmount: number;
  amountPaid: number;
};

function initialForm(booking: GuestBookingEditData) {
  return {
    listingId: booking.listingId, checkIn: booking.checkIn.slice(0, 10), checkOut: booking.checkOut.slice(0, 10),
    guests: booking.guests, contactPhone: booking.contactPhone ?? "",
    reasonForVisit: booking.reasonForVisit ?? "", adminNote: booking.adminNote ?? "",
  };
}

export function GuestBookingEdit({ booking, listings }: { booking: GuestBookingEditData; listings: BookingListingOption[] }) {
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState(() => initialForm(booking));
  const [revision, setRevision] = useState(booking.updatedAt);

  async function save() {
    if (busy) return;
    setError("");
    if (!form.checkIn || !form.checkOut || form.checkOut <= form.checkIn) {
      setError("Choose a check-out date after check-in.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(`/api/admin/bookings/${encodeURIComponent(booking.id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "edit", updatedAt: revision, ...form,
          contactPhone: form.contactPhone.trim() || null,
          reasonForVisit: form.reasonForVisit.trim() || null, adminNote: form.adminNote.trim() || null,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save booking changes.");
      setOpen(false);
      window.location.reload();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save booking changes. Please retry.");
    } finally { setBusy(false); }
  }

  if (!open) return (
    <Button type="button" variant="outline" size="sm" onClick={() => {
      setForm(initialForm(booking)); setRevision(booking.updatedAt); setError(""); setOpen(true);
    }}><Pencil className="h-3.5 w-3.5" /> Edit</Button>
  );

  return (
    <div role="region" aria-label="Edit guest booking" className="mt-3 w-full min-w-0 space-y-3 rounded-xl border bg-muted/20 p-4">
      <p className="break-words text-sm font-medium">Booking for {booking.guestName}</p>
      <fieldset disabled={busy} className="grid min-w-0 gap-3 md:grid-cols-2">
        <BookingStayFields listings={listings} listingId={form.listingId} blockId={booking.blockId}
          checkIn={form.checkIn} checkOut={form.checkOut}
          onListingChange={(listingId) => setForm((current) => ({ ...current, listingId }))}
          onDatesChange={(checkIn, checkOut) => setForm((current) => ({ ...current, checkIn, checkOut }))} />
        <div className="min-w-0 space-y-1">
          <Label htmlFor={`${fieldId}-guests`}>Guests</Label>
          <Input id={`${fieldId}-guests`} type="number" min={1} max={50} value={form.guests || ""}
            onChange={(event) => setForm((current) => ({ ...current, guests: Number(event.target.value) }))} />
        </div>
        <div className="min-w-0 space-y-1">
          <Label htmlFor={`${fieldId}-phone`}>Contact phone</Label>
          <Input id={`${fieldId}-phone`} type="tel" maxLength={40} value={form.contactPhone}
            onChange={(event) => setForm((current) => ({ ...current, contactPhone: event.target.value }))} />
        </div>
        <div className="space-y-1 md:col-span-2">
          <Label htmlFor={`${fieldId}-reason`}>Reason for visit</Label>
          <Textarea id={`${fieldId}-reason`} maxLength={500} value={form.reasonForVisit}
            onChange={(event) => setForm((current) => ({ ...current, reasonForVisit: event.target.value }))} />
        </div>
        <div className="space-y-1 md:col-span-2">
          <Label htmlFor={`${fieldId}-note`}>Admin note</Label>
          <Textarea id={`${fieldId}-note`} maxLength={500} value={form.adminNote}
            onChange={(event) => setForm((current) => ({ ...current, adminNote: event.target.value }))} />
        </div>
      </fieldset>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Total {formatINR(booking.totalAmount)} | Paid {formatINR(booking.amountPaid)}.
        Changing the flat or dates keeps the agreed price, payment records and guest IDs unchanged.
        No charge, refund or message is sent. The receipt and onboarding details use the new flat after saving.
      </p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={busy} onClick={() => void save()}>{busy ? "Saving..." : "Save changes"}</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
}
