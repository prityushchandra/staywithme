import { NextResponse } from "next/server";
import { cronAuthorizationError } from "@/lib/cron-auth";
import { runArrivalReminders } from "@/lib/arrival-reminders";

export const maxDuration = 300;

export async function GET(req: Request) {
  const error = cronAuthorizationError(req);
  if (error) return error;
  try {
    const result = await runArrivalReminders();
    return NextResponse.json({ ok: result.failed === 0, ...result }, { status: result.failed ? 502 : 200 });
  } catch (error) {
    console.error("[arrival-push] scheduled run failed", error);
    return NextResponse.json({ error: "Could not send arrival reminders." }, { status: 500 });
  }
}
