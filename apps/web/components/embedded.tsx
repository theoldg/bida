"use client";
// Doc: docs/ios.md#the-in-app-browser--a-wall

import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Body, Screen, Scroll, TopBar } from "./chrome";
import { Icon } from "./icons";
import { copy } from "../lib/copy";
import { heldInvites } from "../lib/db/commands";
import { useLive } from "../lib/db/live";
import { formatInvites, route } from "../lib/group-link";
import { embeddedApp, intentLink, looksEmbedded } from "../lib/embedded";
import { isStandalone, looksIos } from "../lib/install";

const never = () => () => {};

const onIos = () =>
  looksIos(navigator.userAgent, navigator.platform, navigator.maxTouchPoints);

export function embedded(): boolean {
  if (typeof window === "undefined") return false;
  return looksEmbedded({ ua: navigator.userAgent, ios: onIos(), standalone: isStandalone() });
}

/**
 * In an in-app browser (`lib/embedded.ts`)? False on the server and through
 * hydration, so the export stays one HTML file and the first client render
 * decides.
 */
export function useEmbedded(): boolean {
  return useSyncExternalStore(never, embedded, () => false);
}

/**
 * Its children only outside an in-app browser: the service worker, which
 * would precache the whole app into a storage nothing comes back to — even
 * on the quick split's link, which `EmbeddedGate` lets through.
 */
export function NotEmbedded({ children }: { children: ReactNode }) {
  return useEmbedded() ? null : <>{children}</>;
}

/**
 * The app, or the way out of the in-app browser it was opened in — never both
 * (`lib/embedded.ts`). **Everything is behind this**, sync included: a
 * webview's storage is one nothing comes back to, so a group joined there is a
 * key that dies and a claim made twice.
 *
 * **Not on a quick split's link** (`/split`): it holds nothing on the phone,
 * so there is nothing to lose here.
 */
export function EmbeddedGate({ children }: { children: ReactNode }) {
  const path = usePathname();
  return useEmbedded() && !NOTHING_HELD.test(path) ? <WayOut /> : <>{children}</>;
}

/**
 * A group's screens carry that group alone, so the host's own *Copy link*
 * gives away no other; the rest carry every group this webview holds.
 */
function useCarry() {
  const id = new URLSearchParams(location.search).get("id") ?? undefined;
  return useLive("wayOut", async () => (await heldInvites(id)).filter((g) => !id || g.groupId === id), [id]);
}

/**
 * iOS's way out is the host app's *Open in browser*, which opens the address
 * as it stands — past the join, a group's id and nothing more. So the address
 * keeps the carry in its fragment, which never reaches a server, and the page
 * Safari opens hands it to `/handover` before it paints (`handoverFrom`). Not
 * on the screens whose fragment is their own.
 */
function KeepInAddress() {
  const groups = useCarry();
  useEffect(() => {
    if (!groups?.length || OWN_FRAGMENT.test(location.pathname)) return;
    const hash = `#${formatInvites(groups)}`;
    if (location.hash !== hash) {
      history.replaceState(history.state, "", location.pathname + location.search + hash);
    }
  });
  return null;
}

const OWN_FRAGMENT = /^\/(join|install|handover|split)(\.html)?$/;

const NOTHING_HELD = /^\/split(\.html)?$/;

/**
 * Set like `BadLinkNotice`: the app can't run here, here's the way out. No
 * back arrow — there is nowhere back to.
 *
 * **The way out differs by platform.** Android takes an `intent:` link, which
 * the system hands to the default browser, when the host lets it — Reddit's
 * webview does nothing with one — so the host's own menu and the link follow
 * it there too; on iOS no page can open Safari, so only those two.
 *
 * The link is the address as it stands, which on an invite holds its key. A
 * webview that ran the app when it didn't refuse carries what it holds instead
 * (`useCarry`, `route.handover`), as an icon launch does, and the address
 * keeps the same for the host's own *Open in browser* (`KeepInAddress`). No
 * link until that read is done.
 *
 * The link is text, not a copy button: Messenger's webview has no clipboard
 * (`lib/clipboard.ts`), so it is selected whole by a hold.
 */
function WayOut() {
  const page = copy.embedded;
  const groups = useCarry();
  const ios = onIos();
  const href = !groups ? undefined
    : groups.length && !OWN_FRAGMENT.test(location.pathname)
      ? `${location.origin}${route.handover(groups)}` : location.href;
  return (
    <Screen>
      <KeepInAddress />
      <Body>
        <TopBar title={<span className="brand">{copy.app.name}</span>} />
        <Scroll>
          <div className="pad keyless">
            <div className="keyless-badge">
              <Icon name="more" size={20} style={ios ? { transform: "rotate(90deg)" } : undefined} />
            </div>
            <h2>{page.title}</h2>
            <p>{page.why(embeddedApp(navigator.userAgent))}</p>
            {!ios && href ? <a className="btn btn-p wayoutbtn" href={intentLink(href)}>{page.open}</a> : null}
            <p className="wayouthow">{withMenu(ios ? page.how : page.howElse, ios)}</p>
            {href ? <>
              <p className="wayoutor">{page.orCopy}</p>
              <div className="linkbox wayoutlink"><span className="selectable">{href}</span></div>
            </> : null}
          </div>
        </Scroll>
      </Body>
    </Screen>
  );
}

/**
 * The copy's `⋯` drawn as the button it names, so the eye finds it in the
 * host's bar: across on iOS, upright as Android's hosts draw it.
 */
function withMenu(line: string, across: boolean): ReactNode {
  const [before, ...after] = line.split("⋯");
  return after.length
    ? <>{before}<span className="menuchip" role="img" aria-label="⋯"><Icon name="more" size={14} style={across ? { transform: "rotate(90deg)" } : undefined} /></span>{after.join("⋯")}</>
    : line;
}
