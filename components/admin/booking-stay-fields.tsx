"use client";

import { useEffect, useId, useState } from "react";
import { z } from "zod";
import { DateRangePicker } from "@/components/date-range-picker";
import { Label } from "@/components/ui/label";
import { BookingDateRanges, type BookingRangeSelection } from "./booking-date-ranges";

export type BookingListingOption = { id: string; label: string };
const calendarSchema = z.object({ blocks: z.array(z.object({
  id: z.string(), startDate: z.string().datetime(), endDate: z.string().datetime(),
})) });

export function BookingStayFields({
  listings, listingId, blockId, blockIds, checkIn, checkOut, onListingChange, onDatesChange, rangeSelection,
}: {
  listings: BookingListingOption[];
  listingId: string;
  blockId: string | null;
  blockIds?: readonly string[];
  rangeSelection?: BookingRangeSelection;
  checkIn: string;
  checkOut: string;
  onListingChange: (id: string) => void;
  onDatesChange: (checkIn: string, checkOut: string) => void;
}) {
  const fieldId = useId();
  const [blocks, setBlocks] = useState<{ startDate: string; endDate: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const excludedIds = (blockIds ?? (blockId ? [blockId] : [])).join("\n");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setBlocks([]);
    async function load() {
      try {
        const response = await fetch(`/api/listings/${encodeURIComponent(listingId)}/availability`, {
          cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error("Could not load this flat's calendar.");
        const parsed = calendarSchema.safeParse(await response.json());
        if (!parsed.success) throw new Error("Could not read this flat's calendar.");
        const excluded = new Set(excludedIds.split("\n"));
        if (!controller.signal.aborted) setBlocks(parsed.data.blocks.filter((block) => !excluded.has(block.id)));
      } catch (error) {
        if (!controller.signal.aborted) {
          setError(error instanceof Error ? error.message : "Could not load this flat's calendar.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [listingId, excludedIds, retry]);

  return (
    <>
      <div className="min-w-0 space-y-1 md:col-span-2">
        <Label htmlFor={fieldId}>Flat / listing</Label>
        <select id={fieldId} value={listingId} onChange={(event) => onListingChange(event.target.value)}
          className="h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm">
          {listings.map((listing) => <option key={listing.id} value={listing.id}>{listing.label}</option>)}
        </select>
        <p className="text-xs text-muted-foreground">Changes the flat assigned to this booking, not the listing&apos;s flat number.</p>
      </div>
      <div className="min-w-0 space-y-1 md:col-span-2">
        <Label>Dates</Label>
        {rangeSelection ? <BookingDateRanges {...rangeSelection} blockedRanges={blocks} /> :
          <DateRangePicker variant="card" checkIn={checkIn} checkOut={checkOut} blockedRanges={blocks}
            allowBlocked allowPast onChange={onDatesChange} />}
        {loading && <p role="status" className="text-xs text-muted-foreground">Loading this flat&apos;s calendar...</p>}
        {error && <p role="alert" className="text-xs text-destructive">
          {error} Saving will still check for conflicts. {" "}
          <button type="button" className="underline" onClick={() => setRetry((value) => value + 1)}>Retry calendar</button>
        </p>}
      </div>
    </>
  );
}
