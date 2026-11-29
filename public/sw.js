// Only for timer notifications; nothing is cached.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(d.title || "Timer done", { body: d.body || "", tag: d.id, icon: "/nibble/icons/icon-192.png", vibrate: [300, 150, 300] }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((all) => {
    const open = all.find((c) => new URL(c.url).pathname.startsWith("/nibble"));
    return open ? open.focus() : self.clients.openWindow("/nibble/");
  }));
});
