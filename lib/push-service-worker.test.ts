import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

function worker() {
  const handlers = new Map<string, (event: object) => void>();
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const clients = { claim: vi.fn(), matchAll: vi.fn().mockResolvedValue([]), openWindow: vi.fn().mockResolvedValue(undefined) };
  const log = vi.fn();
  runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), {
    URL, console: { error: log },
    self: { addEventListener: (name: string, handler: (event: object) => void) => handlers.set(name, handler),
      location: { origin: "https://staywithme.co.in" }, registration: { showNotification }, clients },
  });
  async function fire(name: string, event: object) {
    let task: Promise<unknown> | undefined;
    handlers.get(name)!({ ...event, waitUntil: (promise: Promise<unknown>) => { task = promise; } });
    await task;
  }
  return { fire, showNotification, clients, log };
}

describe("phone notification service worker", () => {
  it("shows a visible alert and opens its internal booking search without exposing an external URL", async () => {
    const w = worker();
    await w.fire("push", { data: { json: () => ({ title: "Arrival tomorrow", body: "Flat G1601", tag: "stay-1", url: "/admin/booking-search?flat=example" }) } });
    expect(w.showNotification).toHaveBeenCalledWith("Arrival tomorrow", expect.objectContaining({ body: "Flat G1601", tag: "stay-1", data: { url: "https://staywithme.co.in/admin/booking-search?flat=example" } }));
    await w.fire("notificationclick", { notification: { close: vi.fn(), data: { url: "https://unrelated.example/" } } });
    expect(w.clients.openWindow).toHaveBeenCalledWith("https://staywithme.co.in/admin/notifications");
  });
  it("keeps malformed pushes visible and logs the payload error", async () => {
    const w = worker();
    await w.fire("push", { data: { json: () => { throw new Error("invalid JSON"); } } });
    expect(w.log).toHaveBeenCalled();
    expect(w.showNotification).toHaveBeenCalledWith("StayWithMe", expect.objectContaining({ body: "Open the app to view your admin notification." }));
    await w.fire("push", { data: { json: () => ({ title: "Arrival", body: "View booking", url: "https://[" }) } });
    expect(w.showNotification).toHaveBeenLastCalledWith("Arrival", expect.objectContaining({ data: { url: "https://staywithme.co.in/admin/notifications" } }));
  });
  it("focuses the installed app when the user taps a notification", async () => {
    const w = worker();
    const focus = vi.fn(); const navigate = vi.fn().mockResolvedValue({ focus });
    w.clients.matchAll.mockResolvedValue([{ url: "https://staywithme.co.in/", navigate }]);
    await w.fire("notificationclick", { notification: { close: vi.fn(), data: { url: "/admin/notifications" } } });
    expect(navigate).toHaveBeenCalledWith("https://staywithme.co.in/admin/notifications");
    expect(focus).toHaveBeenCalled();
  });
});
