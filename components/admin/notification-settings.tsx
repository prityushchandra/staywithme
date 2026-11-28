"use client";

import { useEffect, useState } from "react";
import { Bell, CheckCircle2, Smartphone } from "lucide-react";
import { z } from "zod";
import { Button } from "@/components/ui/button";

const deviceSchema = z.object({
  id: z.string(), endpoint: z.string(), arrivalReminders: z.boolean(), lastTestSentAt: z.string().nullable(),
});
type DeviceState = z.infer<typeof deviceSchema>;
type Support = "loading" | "ready" | "home-screen" | "unsupported" | "error";

function applicationKey(value: string): ArrayBuffer {
  const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index);
  return bytes.buffer;
}

async function request(body: object) {
  const response = await fetch("/api/admin/notifications", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = z.object({ error: z.string() }).safeParse(data);
    throw new Error(response.status === 410
      ? "This device subscription expired. Turn off notifications below, then enable them again."
      : parsed.success ? parsed.data.error : "Could not update notifications. Please retry.");
  }
  return data;
}

async function updateDevice(body: object) {
  const result = z.object({ subscription: deviceSchema }).safeParse(await request(body));
  if (!result.success) throw new Error("Could not read the notification settings. Reload this page and try again.");
  return result.data.subscription;
}

export function NotificationSettings({ publicKey, devices }: { publicKey: string | null; devices: DeviceState[] }) {
  const [support, setSupport] = useState<Support>("loading");
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const [browserSubscription, setBrowserSubscription] = useState<PushSubscription | null>(null);
  const [device, setDevice] = useState<DeviceState | null>(null);
  const [permission, setPermission] = useState<NotificationPermission>("default");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const standalone = window.matchMedia("(display-mode: standalone)").matches ||
      ("standalone" in navigator && navigator.standalone === true);
    if (ios && !standalone) { setSupport("home-screen"); return; }
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setSupport("unsupported"); return;
    }
    setPermission(Notification.permission);
    setSupport("loading");
    setError("");
    async function prepare() {
      try {
        await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
        const worker = await navigator.serviceWorker.ready;
        const subscription = await worker.pushManager.getSubscription();
        if (!active) return;
        setRegistration(worker);
        setBrowserSubscription(subscription);
        setDevice(devices.find((item) => item.endpoint === subscription?.endpoint) ?? null);
        setSupport("ready");
      } catch (error) {
        if (active) {
          setError(error instanceof Error ? error.message : "Could not prepare phone notifications.");
          setSupport("error");
        }
      }
    }
    void prepare();
    return () => { active = false; };
  }, [devices, retry]);

  function reportError(error: unknown) {
    setPermission(Notification.permission);
    setError(error instanceof DOMException && error.name === "NotAllowedError"
      ? "Notifications were not allowed. Check iPhone Settings > Notifications > StayWithMe, then retry."
      : error instanceof Error ? error.message : "Could not update notifications. Please retry.");
  }

  async function enableAndTest() {
    if (!registration || !publicKey) { setError("Notifications are not ready yet. Reload this page and try again."); return; }
    setBusy(true); setError(""); setMessage("");
    try {
      // iOS requires subscribe() directly in the tap handler, before any fetch.
      const subscription = browserSubscription ?? await registration.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: applicationKey(publicKey),
      });
      setBrowserSubscription(subscription);
      setPermission(Notification.permission);
      const saved = await updateDevice({ action: "subscribe", subscription: subscription.toJSON() });
      setDevice(saved);
      setDevice(await updateDevice({ action: "test", id: saved.id }));
      setMessage("Test accepted by the push service. Check your iPhone notifications, then confirm receipt below.");
    } catch (error) { reportError(error); }
    finally { setBusy(false); }
  }

  async function act(action: "test" | "confirm-test" | "disable") {
    if (!device) { setError("Enable notifications on this device first."); return; }
    setBusy(true); setError(""); setMessage("");
    try {
      if (action === "disable") {
        await request({ action, id: device.id });
        setDevice(null);
        if (browserSubscription) await browserSubscription.unsubscribe();
        setBrowserSubscription(null);
        setMessage("Notifications are off on this device.");
      } else {
        setDevice(await updateDevice({ action, id: device.id }));
        setMessage(action === "test"
          ? "Test accepted by the push service. Check your iPhone notifications."
          : "Arrival reminders are on for this device: 11:00 AM IST, the day before check-in.");
      }
    } catch (error) { reportError(error); }
    finally { setBusy(false); }
  }

  return (
    <section className="max-w-2xl space-y-4 rounded-2xl border bg-card p-4 sm:p-6">
      <div className="flex items-start gap-3">
        <Smartphone className="mt-0.5 h-5 w-5 shrink-0" />
        <div>
          <h2 className="font-semibold">This device</h2>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
            On iPhone, open StayWithMe from its Home Screen icon. Allow notifications when prompted.
            Reminders stay off until you receive the test and confirm it here.
          </p>
        </div>
      </div>
      {!publicKey && <p role="alert" className="text-sm text-destructive">Phone notifications are not configured yet.</p>}
      {support === "loading" && <p role="status" className="text-sm text-muted-foreground">Preparing notifications...</p>}
      {support === "home-screen" && <p className="text-sm leading-relaxed">
        Open the StayWithMe icon on your Home Screen, rather than a Safari tab. If needed, use Safari&apos;s
        Share menu, choose Add to Home Screen, then open the new icon and return to Admin &gt; Notifications.
      </p>}
      {support === "unsupported" && <p className="text-sm">Use the Home Screen app on iOS 16.4 or newer to enable iPhone notifications.</p>}
      {support === "error" && <Button variant="outline" onClick={() => setRetry((value) => value + 1)}>Retry setup</Button>}
      {support === "ready" && <>
        {permission === "denied" && <p className="text-sm text-destructive">
          Notifications are blocked. Allow them in iPhone Settings &gt; Notifications &gt; StayWithMe, then reopen this page.
        </p>}
        {device?.arrivalReminders ? (
          <p className="flex items-start gap-2 rounded-xl bg-green-500/10 p-3 text-sm">
            <CheckCircle2 className="h-4 w-4 shrink-0" /> Arrival reminders are on: 11:00 AM IST, one day before check-in.
          </p>
        ) : <p className="rounded-xl bg-muted/50 p-3 text-sm">Arrival reminders are off until the phone test is confirmed.</p>}
        <div className="flex flex-wrap gap-2">
          {!device ? (
            <Button disabled={busy || !publicKey || permission === "denied"} onClick={() => void enableAndTest()}>
              <Bell className="h-4 w-4" /> {busy ? "Setting up..." : "Enable & send test"}
            </Button>
          ) : <>
            <Button variant="outline" disabled={busy || permission === "denied"} onClick={() => void act("test")}>Send test notification</Button>
            {!device.arrivalReminders && device.lastTestSentAt && <Button
              className="h-auto min-h-10 whitespace-normal" disabled={busy || permission !== "granted"}
              onClick={() => void act("confirm-test")}
            >Test received - enable reminders</Button>}
            <Button variant="outline" disabled={busy} onClick={() => void act("disable")}>Turn off notifications</Button>
          </>}
        </div>
        {device?.lastTestSentAt && !device.arrivalReminders && <p className="text-xs leading-relaxed text-muted-foreground">
          Only confirm after seeing the test on your iPhone. A successful send does not prove that the phone displayed it.
        </p>}
      </>}
      {message && <p role="status" className="text-sm leading-relaxed">{message}</p>}
      {error && <p role="alert" className="text-sm leading-relaxed text-destructive">{error}</p>}
    </section>
  );
}
