"use client";
// Doc: docs/navigation.md#routing

import Link from "next/link";
import { useEffect, useState } from "react";
import { Body, Screen, Scroll, TopBar } from "@/components/chrome";
import { setDark, useDark } from "@/components/dark-mode";
import { Icon, type IconName } from "@/components/icons";
import { useInstallOffer, usePushPermission } from "@/components/install";
import { copy } from "@/lib/copy";
import { type NotifyLevel } from "@/lib/db/dexie";
import { chosenLook, setLook, type Look } from "@/lib/look";
import { route } from "@/lib/group-link";
import { useDevice } from "@/lib/hooks";
import { notifyLevel, setNotifyLevel } from "@/lib/push";
import { useUpdateState } from "@/components/update";
import { applyUpdate } from "@/lib/update";
import { VERSION } from "@/lib/version";

/**
 * The phone's settings, the same screen from the groups list and from inside
 * a group, so back goes wherever it was opened from: how it looks, what it
 * is told, which build it runs, and a way on to **Advanced** (`/advanced`) for what nobody needs
 * by default.
 */
export default function SettingsPage() {
  return (
    <Screen>
      <Body>
        <TopBar title={copy.settings.title} back />
        <Scroll>
          <div className="pad about settings">
            <Theme />
            <LookChoice />
            <Notifications />
            <Version />
            {/* What nobody needs by default is a screen of its own, one press away. */}
            <Link href={route.advanced()} className="setlink">
              {copy.advanced.title}
              <Icon name="chev" size={15} />
            </Link>
          </div>
        </Scroll>
      </Body>
    </Screen>
  );
}

/**
 * One setting: an eyebrow over a segmented control as wide as its words, and
 * under it, when there is one, a line saying what the chosen answer means.
 * Theme and notifications are both this, so they read alike.
 */
function Choice<T extends string>({ title, options, chosen, onChoose, disabled, note }: {
  title: string;
  options: readonly { value: T; label: string; icon?: IconName; iconSize?: number }[];
  chosen: T;
  onChoose: (value: T) => void;
  disabled?: boolean;
  note?: string;
}) {
  return (
    <section className="aboutsect">
      <h4>{title}</h4>
      <div className="seg" role="group" aria-label={title}>
        {options.map((o) => (
          <button key={o.value} type="button" className={o.value === chosen ? "on" : ""}
            aria-pressed={o.value === chosen} disabled={disabled}
            onClick={() => { if (o.value !== chosen) onChoose(o.value); }}>
            {o.icon ? <Icon name={o.icon} size={o.iconSize ?? 13} /> : null}
            {o.label}
          </button>
        ))}
      </div>
      {note ? <p className="keynote">{note}</p> : null}
    </section>
  );
}

/** Two ways: the phone's own look until one is pressed (`setDark`). */
function Theme() {
  const dark = useDark();
  const { theme } = copy.settings;
  return (
    <Choice title={theme.title} chosen={dark ? "dark" : "light"}
      options={[
        { value: "light", label: theme.light, icon: "sun" },
        { value: "dark", label: theme.dark, icon: "moon" },
      ]}
      onChoose={(v) => setDark(v === "dark")} />
  );
}

/**
 * Classic or rounded (globals.css's last block). No reload: the attribute on
 * `<html>` is the whole switch. Read after mount, since the static export's
 * first render has no localStorage.
 */
function LookChoice() {
  const [look, setShown] = useState<Look>("classic");
  useEffect(() => setShown(chosenLook()), []);
  const { look: words } = copy.settings;
  return (
    <Choice title={words.title} chosen={look}
      options={(["classic", "rounded"] as const).map((l) => ({ value: l, label: words[l] }))}
      onChoose={(l) => { setLook(l); setShown(l); }} />
  );
}

const LEVELS: readonly NotifyLevel[] = ["off", "own", "all"];
/** The double bell is two small bells, so a size up to sit level with one. */
const BELLS = { off: { icon: "bell-off", iconSize: 13 }, own: { icon: "bell", iconSize: 13 },
  all: { icon: "bells", iconSize: 15 } } as const satisfies Record<NotifyLevel, { icon: IconName; iconSize: number }>;

/**
 * Off, just me, or all (`NotifyScope`). **Only in the installed app**, which
 * is the only place iOS delivers a push and where the offer card asks first.
 * Choosing one without permission is the tap that asks for it.
 *
 * **The tapped answer is drawn chosen at once**, and held until the device
 * says so: nothing is disabled meanwhile, since a control dimming while it
 * saves reads as every other option flickering. Only the prompt is waited on
 * — the subscription follows by itself (`keepLevel`) — and a refused prompt
 * puts the old answer back.
 */
function Notifications() {
  const installed = useInstallOffer() === "installed";
  const state = usePushPermission();
  const device = useDevice();
  const [pending, setPending] = useState<NotifyLevel | null>(null);
  const kept = device ? notifyLevel(state, device.notify) : null;
  // Let go once the live device shows it, not when the write resolves: the
  // read lags the write, and the old answer would flash between.
  useEffect(() => { if (pending !== null && kept === pending) setPending(null); }, [pending, kept]);
  if (!installed || state === "unsupported" || !kept) return null;
  const { notify } = copy.settings;
  const level = pending ?? kept;
  const blocked = state === "denied" && pending === null;
  const choose = (next: NotifyLevel) => {
    setPending(next);
    void setNotifyLevel(next).then((ok) => { if (!ok) setPending(null); });
  };
  return (
    <Choice title={notify.title} chosen={level} disabled={blocked}
      options={LEVELS.map((l) => ({ value: l, label: notify.level[l], ...BELLS[l] }))}
      onChoose={choose} note={blocked ? notify.blocked : notify.means[level]} />
  );
}

/**
 * Which build this is, and — when a newer one has taken over and this page is
 * still the old one — the tap that takes it. The app takes it by itself on
 * the next return to the front (lib/update.ts); this is for not waiting.
 */
function Version() {
  const state = useUpdateState();
  const { version } = copy.settings;
  return (
    <section className="aboutsect">
      <h4>{version.title}</h4>
      <div className="verrow">
        <div>
          <div className="vernum">{copy.about.version}{VERSION}</div>
          {state === "none" ? null : <div className="vernote">{copy.update.title}</div>}
        </div>
        {state === "none" ? null : (
          <button type="button" className="btn btn-s" disabled={state === "applying"} onClick={applyUpdate}>
            {state === "applying" ? <span className="spinner" /> : null}{copy.update.act}
          </button>
        )}
      </div>
    </section>
  );
}
