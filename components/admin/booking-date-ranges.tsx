"use client";

import { useId, useState } from "react";
import { DateRangePicker } from "@/components/date-range-picker";
import { Button } from "@/components/ui/button";
import { bookingStaysSchema, totalStayNights, type BookingStayInput } from "@/lib/booking-stays";
import { toUtcDate } from "@/lib/dates";

export type BookingRangeSelection = {
  ranges: BookingStayInput[];
  multiple: boolean;
  onChange: (ranges: BookingStayInput[]) => void;
  onMultipleChange: (multiple: boolean) => void;
};

function label(value: string) {
  return value ? toUtcDate(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "Choose date";
}

export function BookingDateRanges({ ranges, multiple, onChange, onMultipleChange, blockedRanges }: BookingRangeSelection & {
  blockedRanges: { startDate: string; endDate: string }[];
}) {
  const id = useId();
  const [selected, setSelected] = useState(0);
  const active = Math.min(selected, ranges.length - 1);
  const range = ranges[active];
  const complete = ranges.every((stay) => stay.checkIn && stay.checkOut);
  const parsed = complete ? bookingStaysSchema.safeParse(ranges) : null;

  return (
    <div className="min-w-0 space-y-3">
      <label htmlFor={id} className="flex items-center gap-2 text-sm font-medium">
        <input id={id} type="checkbox" checked={multiple} className="h-4 w-4 accent-brand" onChange={(event) => {
          onMultipleChange(event.target.checked);
          if (!event.target.checked) { onChange([ranges[0]]); setSelected(0); }
        }} />
        Multiple date ranges
      </label>
      {multiple && <>
        <p className="text-xs text-muted-foreground">One booking and one total price. Gaps between ranges stay available. Turning this off keeps only the first range.</p>
        <div className="space-y-2">
          {ranges.map((stay, index) => <div key={index} className="flex min-w-0 flex-wrap items-center gap-2">
            <Button type="button" variant={index === active ? "secondary" : "outline"}
              className="h-auto min-h-10 max-w-full whitespace-normal text-left" aria-pressed={index === active}
              aria-label={`Edit date range ${index + 1}`} onClick={() => setSelected(index)}>
              Range {index + 1}: {label(stay.checkIn)} - {label(stay.checkOut)}
            </Button>
            {ranges.length > 1 && <Button type="button" variant="ghost" size="sm" aria-label={`Remove date range ${index + 1}`} onClick={() => {
              onChange(ranges.filter((_, position) => position !== index));
              setSelected(active > index ? active - 1 : Math.min(active, ranges.length - 2));
            }}>Remove</Button>}
          </div>)}
        </div>
        <p className="text-sm font-medium">Select dates for range {active + 1}</p>
      </>}
      <DateRangePicker key={active} variant="card" checkIn={range.checkIn} checkOut={range.checkOut}
        blockedRanges={blockedRanges} allowBlocked allowPast onChange={(checkIn, checkOut) => {
          onChange(ranges.map((stay, index) => index === active ? { checkIn, checkOut } : stay));
        }} />
      {multiple && <Button type="button" variant="outline" disabled={!complete} onClick={() => {
        onChange([...ranges, { checkIn: "", checkOut: "" }]); setSelected(ranges.length);
      }}>Add date range</Button>}
      {parsed?.success && multiple && <p className="text-sm text-muted-foreground">
        {totalStayNights(parsed.data.map((stay) => ({ checkIn: toUtcDate(stay.checkIn), checkOut: toUtcDate(stay.checkOut) })))} total nights across {ranges.length} date range{ranges.length === 1 ? "" : "s"}.
      </p>}
      {parsed && !parsed.success && <p role="alert" className="text-sm text-destructive">{parsed.error.issues[0].message}</p>}
    </div>
  );
}
