"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BookingStayFields, type BookingListingOption } from "./booking-stay-fields";
import { bookingStaysSchema, type BookingStayInput } from "@/lib/booking-stays";
import {
  applyUploadedGuests, GuestUploadErrors, OfflineGuestFields, offlineGuestDrafts,
  offlineGuestPayload, uploadOfflineGuestFiles,
  type GuestUpload, type GuestUploadFailure, type OfflineGuestDraft, type OfflineGuestRecord,
} from "@/components/admin/offline-guest-fields";

export type OfflineBookingEditData = {
  id: string;
  listingId: string;
  blockId: string | null;
  updatedAt: string;
  guestName: string;
  guestPhone: string | null;
  guests: number;
  checkIn: string; // ISO
  checkOut: string; // ISO
  stays?: readonly (BookingStayInput & { blockId: string | null })[];
  totalPrice: number; // paise
  amountPaid: number; // paise
  source: string;
  note: string | null;
  guestDetails: readonly OfflineGuestRecord[];
};

type ConflictRange = { startDate: string; endDate: string; kind: string; guestName?: string | null };

function isoToYmd(iso: string) {
  return iso.slice(0, 10);
}
function paiseToRupees(p: number) {
  return p ? String(Math.round(p) / 100) : "";
}
function fmtDay(iso: string) {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
function kindLabel(kind: string) {
  if (kind === "BOOKING") return "Booked";
  if (kind === "ICAL") return "Imported (Airbnb/other)";
  return "Blocked";
}

function initialForm(booking: OfflineBookingEditData) {
  return {
    listingId: booking.listingId,
    guestName: booking.guestName,
    guestPhone: booking.guestPhone ?? "",
    guests: booking.guests,
    dateRanges: (booking.stays?.length ? booking.stays : [booking]).map((stay) => ({
      checkIn: isoToYmd(stay.checkIn), checkOut: isoToYmd(stay.checkOut),
    })),
    multipleRanges: (booking.stays?.length ?? 0) > 1,
    totalPrice: paiseToRupees(booking.totalPrice),
    amountPaid: paiseToRupees(booking.amountPaid),
    source: booking.source,
    note: booking.note ?? "",
  };
}

export function OfflineBookingEdit({ booking, listings }: { booking: OfflineBookingEditData; listings: BookingListingOption[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflicts, setConflicts] = useState<ConflictRange[] | null>(null);
  const [form, setForm] = useState(() => initialForm(booking));
  const [revision, setRevision] = useState(booking.updatedAt);
  const [guestDrafts, setGuestDrafts] = useState<OfflineGuestDraft[]>(() => offlineGuestDrafts(booking.guestDetails));
  const [uploadFailures, setUploadFailures] = useState<GuestUploadFailure[]>([]);
  const [uploadProgress, setUploadProgress] = useState("");

  function set(name: string, value: string | number) {
    setForm((c) => ({ ...c, [name]: value }));
    setConflicts(null);
  }

  async function finishUploads(uploads: readonly GuestUpload[]) {
    const result = await uploadOfflineGuestFiles(booking.id, uploads, (guest, current, total) => {
      setUploadProgress(`Uploading Guest ${guest}'s ID (${current} of ${total})...`);
    });
    setGuestDrafts((current) => applyUploadedGuests(current, result.saved));
    setUploadFailures(result.failed);
    setConflicts(null);
    if (result.failed.length === 0) {
      setOpen(false);
      window.location.reload();
    } else {
      router.refresh();
    }
  }

  async function retryUploads() {
    if (busy) return;
    setBusy(true);
    try {
      await finishUploads(uploadFailures.map(({ upload }) => upload));
    } finally {
      setUploadProgress("");
      setBusy(false);
    }
  }

  async function submit(override: boolean) {
    if (busy || uploadFailures.length > 0) return;
    setError("");
    const parsedStays = bookingStaysSchema.safeParse(form.dateRanges);
    if (!parsedStays.success) {
      setError(parsedStays.error.issues[0].message);
      return;
    }
    const dateRanges = parsedStays.data;
    let guests: ReturnType<typeof offlineGuestPayload>;
    try {
      guests = offlineGuestPayload(guestDrafts, Number(form.guests), form.guestName);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Check the guest details.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/offline-bookings/${booking.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          listingId: form.listingId,
          updatedAt: revision,
          guestName: form.guestName,
          guestPhone: form.guestPhone.trim() || null,
          guests: Number(form.guests) || 1,
          checkIn: dateRanges[0].checkIn,
          checkOut: dateRanges[dateRanges.length - 1].checkOut,
          dateRanges,
          totalPrice: Number(form.totalPrice || 0),
          amountPaid: Number(form.amountPaid || 0),
          source: form.source,
          note: form.note.trim() || null,
          override,
          guestDetails: guests.guestDetails,
          removeDocumentIds: guests.removeDocumentIds,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.conflict) {
        setConflicts(Array.isArray(data.conflicts) ? data.conflicts : []);
        return;
      }
      if (!res.ok) {
        setError(data.error ?? "Could not save changes.");
        return;
      }
      await finishUploads(guests.uploads);
    } catch {
      setError("Could not save changes. Check your connection and try again.");
    } finally {
      setUploadProgress("");
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <Button type="button" variant="outline" size="sm" onClick={() => {
        setForm(initialForm(booking));
        setRevision(booking.updatedAt);
        setGuestDrafts(offlineGuestDrafts(booking.guestDetails));
        setUploadFailures([]);
        setError("");
        setOpen(true);
      }}>
        <Pencil className="h-3.5 w-3.5" /> Edit
      </Button>
    );
  }

  return (
    <div role="region" aria-label="Edit manual booking" className="mt-3 w-full min-w-0 space-y-3 rounded-xl border bg-muted/20 p-4">
      <fieldset disabled={busy || uploadFailures.length > 0} className="grid min-w-0 gap-3 md:grid-cols-2">
        <BookingStayFields listings={listings} listingId={form.listingId} blockId={booking.blockId}
          blockIds={[booking.blockId, ...(booking.stays ?? []).map((stay) => stay.blockId)].filter((id): id is string => !!id)}
          checkIn={form.dateRanges[0].checkIn} checkOut={form.dateRanges[0].checkOut}
          rangeSelection={{
            ranges: form.dateRanges, multiple: form.multipleRanges,
            onMultipleChange: (multipleRanges) => { setForm((current) => ({ ...current, multipleRanges })); setConflicts(null); },
            onChange: (dateRanges) => { setForm((current) => ({ ...current, dateRanges })); setConflicts(null); },
          }}
          onListingChange={(listingId) => set("listingId", listingId)}
          onDatesChange={(checkIn, checkOut) => { setForm((current) => ({ ...current, dateRanges: [{ checkIn, checkOut }] })); setConflicts(null); }} />
        <div className="space-y-1">
          <Label>Primary guest name</Label>
          <Input maxLength={120} value={form.guestName} onChange={(e) => set("guestName", e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label>Guest phone</Label>
          <Input value={form.guestPhone} onChange={(e) => set("guestPhone", e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label>Guests</Label>
          <Input type="number" min={1} max={50} value={form.guests || ""} onChange={(e) => set("guests", e.target.value === "" ? 0 : Number(e.target.value))} />
        </div>
        <div className="space-y-1">
          <Label>Source</Label>
          <Select value={form.source} onValueChange={(v) => set("source", v)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="OFFLINE">Offline / walk-in</SelectItem>
              <SelectItem value="AIRBNB">Airbnb</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>{form.multipleRanges ? "Total price for all ranges (₹)" : "Total price (₹)"}</Label>
          <Input type="number" min={0} step="0.01" value={form.totalPrice} onChange={(e) => set("totalPrice", e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label>Amount paid (₹)</Label>
          <Input type="number" min={0} step="0.01" value={form.amountPaid} onChange={(e) => set("amountPaid", e.target.value)} />
        </div>
        <div className="space-y-1 md:col-span-2">
          <Label>Note</Label>
          <Textarea value={form.note} onChange={(e) => set("note", e.target.value)} />
        </div>
      </fieldset>

      <OfflineGuestFields
        drafts={guestDrafts}
        count={Number(form.guests)}
        primaryName={form.guestName}
        onChange={setGuestDrafts}
        disabled={busy || uploadFailures.length > 0}
      />

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {uploadProgress && <p role="status" className="text-sm text-muted-foreground">{uploadProgress}</p>}
      <GuestUploadErrors
        failed={uploadFailures}
        busy={busy}
        onRetry={() => void retryUploads()}
        onContinue={() => { setOpen(false); setUploadFailures([]); window.location.reload(); }}
      />

      {conflicts && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">The new dates overlap an existing block</p>
          {conflicts.length > 0 && (
            <ul className="mt-1 space-y-0.5">
              {conflicts.map((c, i) => (
                <li key={i}>{fmtDay(c.startDate)} → {fmtDay(c.endDate)} · {kindLabel(c.kind)}{c.guestName ? ` — ${c.guestName}` : ""}</li>
              ))}
            </ul>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="destructive" onClick={() => submit(true)} disabled={busy}>
              {busy ? "Saving…" : "Override & save"}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setConflicts(null)} disabled={busy}>Back</Button>
          </div>
        </div>
      )}

      {uploadFailures.length === 0 && <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={() => submit(false)} disabled={busy}>{busy ? "Saving…" : "Save changes"}</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => { setOpen(false); setConflicts(null); setError(""); }} disabled={busy}>Cancel</Button>
      </div>}
    </div>
  );
}
