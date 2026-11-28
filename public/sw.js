self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function adminUrl(value) {
  const fallback = new URL("/admin/notifications", self.location.origin).href;
  if (typeof value !== "string") return fallback;
  try {
    const url = new URL(value, self.location.origin);
    if (url.origin === self.location.origin && url.pathname.startsWith("/admin/")) return url.href;
    throw new Error("Notification link must stay inside the admin app");
  } catch (error) {
    console.error("[staywithme-push] invalid notification link", error);
    return fallback;
  }
}

self.addEventListener("push", (event) => {
  let message;
  try {
    message = event.data.json();
    if (typeof message.title !== "string" || typeof message.body !== "string") throw new Error("Invalid notification payload");
  } catch (error) {
    console.error("[staywithme-push] unreadable notification", error);
    message = { title: "StayWithMe", body: "Open the app to view your admin notification." };
  }
  event.waitUntil(self.registration.showNotification(message.title, {
    body: message.body, icon: "/icons/icon-192.png", badge: "/icons/icon-192.png",
    tag: typeof message.tag === "string" ? message.tag : "staywithme-admin",
    data: { url: adminUrl(message.url) },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = adminUrl(event.notification.data?.url);
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (existing) {
      const navigated = await existing.navigate(url);
      return (navigated || existing).focus();
    }
    return self.clients.openWindow(url);
  })());
});
