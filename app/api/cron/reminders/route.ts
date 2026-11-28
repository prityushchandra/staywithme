import { NextResponse } from "next/server";
import { cronAuthorizationError } from "@/lib/cron-auth";
import { runCheckinReminders } from "@/lib/bookings";
import { runAllCalendarSync } from "@/lib/calendar-sync";

// Sends the "3 days before check-in" reminders. On Vercel this is driven by a
// daily Cron (see vercel.json); on a persistent host the in-process timer in
// instrumentation.ts calls runCheckinReminders directly. You can also hit it
// manually. reminderSentAt dedups, so extra runs are safe.
//
// Auth: when CRON_SECRET is set we require it. Vercel Cron automatically sends
// it as `Authorization: Bearer <CRON_SECRET>`; we also accept ?key= / x-cron-key
// for manual/external triggers.
export const maxDuration = 60; // sending to many bookings can take a while

async function run(req: Request) {
  const error = cronAuthorizationError(req);
  if (error) return error;
  const sent = await runCheckinReminders();
  // Also refresh external (Airbnb) calendars so imported blocks stay current.
  const calendars = await runAllCalendarSync();
  return NextResponse.json({ ok: true, sent, calendars });
}

export const POST = run;
export const GET = run;
