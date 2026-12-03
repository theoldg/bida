"use client";
// Doc: docs/pwa.md

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { registerServiceWorker } from "../lib/update";

/**
 * Registers the app-shell service worker once, after first paint — and, with
 * it, the watch for the next build (lib/update.ts). Drawing what that watch
 * finds is `components/update.tsx`, on the groups list.
 */
export function RegisterServiceWorker() {
  const router = useRouter();
  useEffect(registerServiceWorker, []);
  useEffect(() => openFromNotification((url) => router.push(url)), [router]);
  return null;
}

/**
 * A notification tapped while the app is open: routed here, not loaded again
 * (`routedIn`, sw.js). Answering is what tells the worker it was handled.
 */
function openFromNotification(go: (url: string) => void): (() => void) | undefined {
  const sw = typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
  if (!sw) return undefined;
  const onMessage = (event: MessageEvent<{ type?: unknown; url?: unknown }>) => {
    const { type, url } = event.data ?? {};
    if (type !== "open" || typeof url !== "string" || !url.startsWith("/") || url.startsWith("//")) return;
    event.ports[0]?.postMessage("ok");
    if (url !== location.pathname + location.search) go(url);
  };
  sw.addEventListener("message", onMessage);
  // Messages wait for this, or for the page to finish loading.
  sw.startMessages();
  return () => sw.removeEventListener("message", onMessage);
}
