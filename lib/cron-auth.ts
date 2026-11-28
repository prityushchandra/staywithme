import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

export function cronAuthorizationError(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return process.env.NODE_ENV === "production"
    ? NextResponse.json({ error: "not configured" }, { status: 503 }) : null;
  const matches = (value: string) => timingSafeEqual(createHash("sha256").update(value).digest(), createHash("sha256").update(secret).digest());
  const authorization = req.headers.get("authorization") ?? "";
  const bearer = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const key = new URL(req.url).searchParams.get("key") ?? req.headers.get("x-cron-key") ?? "";
  return matches(bearer) || matches(key) ? null : NextResponse.json({ error: "unauthorized" }, { status: 401 });
}
