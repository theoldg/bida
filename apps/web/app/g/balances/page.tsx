"use client";
// Doc: docs/data-model.md#balances-and-settle-up

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import {
  amountWorth, latestRate, type CurrencyCode, type EntryRateSource, type Rate, type Transfer,
} from "@bida/core";
import { RateChip, RateDialog } from "@/components/rate-dialog";
import { rateDayOf } from "@/lib/entry-rate";
import { CurrencyPicker } from "@/components/currency-picker";
import { barFloorMinor } from "@/lib/bar-floor";
import { lookUpRate } from "@/lib/rates";
import { keepSettleIn, settleIn, wantsFresh, type SettleIn } from "@/lib/settle-rate";
import { Card, signClass } from "@/components/bits";
import {
  BadLink, Body, QueryBoundary, Screen, Scroll, SupportFab, TopBar,
} from "@/components/chrome";
import { ConfirmDialog, Dialog } from "@/components/dialog";
import { FlipCheck, Icon } from "@/components/icons";
import { SyncBanner } from "@/components/sync-banner";
import { hasClipboard, writeClipboardText } from "@/lib/clipboard";
import { copy } from "@/lib/copy";
import { recordSettlement, setPaymentInfo } from "@/lib/db/commands";
import { NO_AUTOFILL } from "@/lib/autofill";
import { figure, money } from "@/lib/format";
import { route } from "@/lib/group-link";
import { tick } from "@/lib/haptics";
import { useClaimGate, useFlash, useGroupData } from "@/lib/hooks";
import type { GroupData } from "@/lib/hooks";

/**
 * Who is up, who is down, and settling. Pressed into from the ledger's balance
 * card, so back is the ledger. The corner is the tip jar's (app/g/tip), not the
 * ledger's two ways to start an expense.
 */
export default function BalancesPage() {
  return <QueryBoundary><BalancesScreen /></QueryBoundary>;
}

function BalancesScreen() {
  const params = useSearchParams();
  const groupId = params.get("id") ?? undefined;
  const data = useGroupData(groupId);
  const unclaimed = useClaimGate(groupId, data);

  if (!groupId) return <BadLink />;
  if (!data.loading && !data.group) return <BadLink />;
  // The frame while loading, as on the ledger: a bare top bar looks like a tap
  // that didn't land.
  if (unclaimed || !data.group) {
    return (
      <Screen>
        <Body><TopBar title={copy.group.balances} back={route.group(groupId)} /></Body>
        <SupportFab href={route.tip(groupId)} />
      </Screen>
    );
  }

  const { group } = data;
  return (
    <Screen>
      <Body>
        <SyncBanner groupId={group.id} pendingOps={data.pendingOps} />
        <TopBar title={copy.group.balances} sub={group.name} back={route.group(group.id)} />
        <Balances data={data} />
      </Body>
      <SupportFab href={route.tip(group.id)} />
    </Screen>
  );
}

/**
 * The bars, then the shortest set of payments that ends them — one scroll,
 * since the payments are what you do about the bars.
 */
function Balances({ data }: { data: GroupData }) {
  const { group, members, balances, nameOf, me, transfers } = data;
  // Which suggested payment is being confirmed, if any — the card is the only
  // thing standing between a tap here and a write.
  const [settling, setSettling] = useState<Transfer | undefined>(undefined);
  const [picking, setPicking] = useState(false);
  const [paying, setPaying] = useState(false);
  const { payIn, pick, typed, askRate, setAskRate } = useSettleIn(data);
  if (!group) return null;
  const base = group.baseCurrency;
  const shownIn = payIn?.code ?? base;
  const inPay = (minor: number) => (payIn ? amountWorth(minor, base, payIn.code, payIn.rate) : minor);
  // **Everyone carrying a balance, not only current members.** A removed
  // member with a position is who you need to see, and dropping them makes the
  // bars stop summing to zero on screen.
  const live = new Set(members.map((m) => m.id));
  const myPaymentInfo = members.find((m) => m.id === me)?.paymentInfo ?? "";
  const rows = [
    ...members.map((m) => ({ id: m.id, name: m.name, gone: false })),
    ...Object.keys(balances.byMember)
      .filter((id) => !live.has(id) && (balances.byMember[id] ?? 0) !== 0)
      .map((id) => ({ id, name: nameOf(id), gone: true }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];
  // Yours first — the payments you have to make or collect are what you came
  // for. Stable, so the rest keep settle-up's own order.
  const mineFirst = [...transfers].sort((a, b) =>
    Number(b.from === me || b.to === me) - Number(a.from === me || a.to === me));
  // Scaled to the largest balance, but never closer in than about €3: cents
  // owed are a sliver, not a full bar.
  const widest = Math.max(barFloorMinor(group.baseCurrency), ...rows.map((r) => Math.abs(balances.byMember[r.id] ?? 0)));

  return (
    <Scroll>
      <div className="balrows">
        {rows.map((m) => {
          const net = balances.byMember[m.id] ?? 0;
          const width = `${(Math.abs(net) / widest) * 50}%`;
          return (
            <div key={m.id} className="balrow">
              <div>
                <div className="balname" style={{ fontSize: "var(--fs-body)", fontWeight: 600, marginBottom: 4 }}>
                  {m.name}
                  {m.id === me ? <>{" "}<span className="baltag">{copy.group.youTag}</span></> : null}
                  {m.gone ? <span className="baltag">{copy.group.hasLeft}</span> : null}
                </div>
                <div className="bar">
                  {net === 0 ? null : net > 0
                    ? <i className="c" style={{ width }} />
                    : <i className="d" style={{ width }} />}
                </div>
              </div>
              <BalanceFigure net={net} currency={group.baseCurrency} />
            </div>
          );
        })}
      </div>

      {balances.problems.length > 0 ? (
        <div className="pad">
          <Card style={{ borderLeft: "2px solid var(--debit)" }}>
            <div style={{ fontSize: "var(--fs-small)", color: "var(--debit)", fontWeight: 600 }}>
              {copy.group.unsplittable(balances.problems.length)}
            </div>
            <p style={{ fontSize: "var(--fs-caption)", color: "var(--ink-2)", margin: "5px 0 0" }}>
              {copy.group.unsplittableWhy(balances.problems[0]!.reason)}
            </p>
          </Card>
        </div>
      ) : null}

      {/* Yours only, and never shown here: it is read where it is paid, on the card below. */}
      <div className="suggesthead">
        <span className="suggesttitle">{copy.group.paymentInfo.title}</span>
        {/* A button, not a chip: it is the one thing on this screen you write. */}
        <button type="button" className="btn btn-s payedit" data-field="payment-info" onClick={() => setPaying(true)}>
          <Icon name={myPaymentInfo ? "edit" : "plus"} size={13} className={myPaymentInfo ? "payglyph-edit" : undefined} />
          {myPaymentInfo ? copy.act.edit : copy.act.add}
        </button>
      </div>

      <div className="suggesthead">
        {/* Square, the heading says so itself: nothing under it to suggest. */}
        <span className="suggesttitle">
          {transfers.length > 0 ? copy.group.suggestedReimbursements : copy.group.allSquare}
        </span>
        {transfers.length > 0 ? (
          <span className="suggestchips">
            {payIn ? (
              <RateChip rate={payIn.rate} digits={4} aria-label={copy.rates.editTitle(payIn.code)}
                onClick={() => setAskRate(payIn.code)} />
            ) : null}
            <button type="button" className="chip suggestcur" aria-label={copy.form.currency} onClick={() => setPicking(true)}>
              {shownIn}<Icon name="updown" size={11} className="pickmark" />
            </button>
          </span>
        ) : null}
      </div>
      <div className="pad" style={{ paddingTop: 16 }}>

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {mineFirst.map((t) => {
            // Faded, not marked: the left bar means "you" in the rows above,
            // and yours are already first. Still a button — anyone may record.
            const involvesMe = t.from === me || t.to === me;
            const owed = inPay(t.amountMinor);
            // A debt smaller than the picked currency's least unit is nothing to
            // pay in it: said so, and not a button, or Record would write 0.00.
            if (owed === 0) {
              return (
                <div key={`${t.from}-${t.to}`} className="card suggestrow notmine">
                  <span className="suggestname">{nameOf(t.from)}</span>
                  <Icon name="arrow" size={16} className="muted" />
                  <span className="suggestname">{nameOf(t.to)}</span>
                  <span className="spacer suggestamts">
                    <span className="suggestwithin">{copy.group.settledWithin(money(1, shownIn))}</span>
                    <span className="sm">{money(t.amountMinor, base)}</span>
                  </span>
                </div>
              );
            }
            return (
              <button key={`${t.from}-${t.to}`} type="button"
                onClick={() => setSettling(t)}
                className={`card suggestrow${involvesMe ? "" : " notmine"}`}>
                <span className="suggestname">{nameOf(t.from)}</span>
                <Icon name="arrow" size={16} className="muted" />
                <span className="suggestname">{nameOf(t.to)}</span>
                <span className="spacer suggestamts">
                  <span className="bignum" style={{ fontSize: "var(--fs-body)" }}>
                    {money(owed, shownIn)}
                  </span>
                  {payIn ? <span className="sm">{money(t.amountMinor, base)}</span> : null}
                </span>
                <Icon name="chev" size={18} className="suggestchev" />
              </button>
            );
          })}
        </div>
      </div>
      <div className="fabclear" />

      {picking ? (
        <CurrencyPicker value={shownIn} first={[base]} used={data.currencies.map((c) => c.currency)}
          onPick={pick}
          onClose={() => setPicking(false)} />
      ) : null}

      {askRate ? (
        <RateDialog groupId={group.id} currency={askRate} base={base} day={rateDayOf(Date.now())}
          current={payIn?.code === askRate ? { rate: payIn.rate, source: payIn.source } : undefined}
          onSave={(rate) => { typed(askRate, rate); setAskRate(undefined); }}
          onClose={() => setAskRate(undefined)} />
      ) : null}

      {settling && me ? (
        <SettleDialog t={settling} groupId={group.id} actor={me} base={base} payIn={payIn}
          nameOf={nameOf} paymentInfo={members.find((m) => m.id === settling.to)?.paymentInfo ?? undefined}
          onClose={() => setSettling(undefined)} />
      ) : null}

      {paying && me ? (
        <PaymentInfoDialog groupId={group.id} me={me} initial={myPaymentInfo} onClose={() => setPaying(false)} />
      ) : null}
    </Scroll>
  );
}

/** Another currency to settle in, and what one of it is worth in the group's. */
interface PayIn { code: string; rate: Rate; source: EntryRateSource }

/** "YYYY-MM-DD" on this phone's calendar, as the feed names days. */
const today = () => rateDayOf(Date.now());

/**
 * The currency Balances settles in and its rate, kept on this phone
 * (lib/settle-rate.ts). Opening the screen, or picking a currency, asks the
 * feed when the kept rate is from an earlier day; a typed one stands. A feed
 * out of reach keeps what was kept, else borrows the group's latest entry in
 * that currency — marked as from no day, so the next visit asks again — else
 * opens the rate dialog.
 */
function useSettleIn(data: GroupData) {
  const groupId = data.group?.id;
  const base = data.group?.baseCurrency;
  const [kept, setKept] = useState<SettleIn | undefined>(undefined);
  const [askRate, setAskRate] = useState<string | undefined>(undefined);
  const shown = kept ?? (groupId && base ? settleIn(groupId, base) : undefined);
  const currency = shown?.currency;

  const save = (next: SettleIn) => {
    if (!groupId) return;
    keepSettleIn(groupId, next);
    setKept(next);
  };

  useEffect(() => {
    if (!groupId || !base || !currency || currency === base) return;
    const now = settleIn(groupId, base);
    const had = now.rates[currency];
    const day = today();
    if (!wantsFresh(had, day)) return;
    let live = true;
    void lookUpRate(groupId, currency, base, day).then(
      (r) => {
        if (!live) return;
        // The pick is this effect's own: what is stored may not name it yet.
        const latest = settleIn(groupId, base);
        save({ currency, rates: { ...latest.rates, [currency]: { rate: r.rate, source: "fetched", day } } });
      },
      () => {
        if (!live || had) return;
        const borrowed = latestRate([...data.expenses, ...data.settlements], data.rates, base, currency);
        const latest = settleIn(groupId, base);
        if (borrowed) save({ currency, rates: { ...latest.rates, [currency]: { rate: borrowed, source: "copied", day: "" } } });
        else setAskRate(currency);
      });
    return () => { live = false; };
    // Asked once per group and currency; the entries only matter on a failure.
  }, [groupId, base, currency]);

  const rate = currency ? shown?.rates[currency] : undefined;
  const payIn: PayIn | undefined = currency && currency !== base && rate
    ? { code: currency, rate: rate.rate, source: rate.source } : undefined;
  return {
    payIn,
    askRate,
    setAskRate,
    pick: (code: string) => { if (shown) save({ ...shown, currency: code }); },
    typed: (code: string, value: Rate) => {
      if (shown) save({ currency: code, rates: { ...shown.rates, [code]: { rate: value, source: "typed", day: today() } } });
    },
  };
}

/**
 * A balance, or a payment, is the figure somebody types into a bank app, so a
 * tap copies it — the number alone (`figure`) — and the press flips to a check.
 * A refused copy says nothing: the figure it would have handed over is already
 * on screen. No clipboard, no button.
 */
function useCopyFigure(minor: number, currency: CurrencyCode) {
  const [copied, setCopied] = useFlash();
  return {
    can: hasClipboard(),
    copied,
    copy: () => void writeClipboardText(figure(minor, currency)).then(() => { setCopied(true); tick(); }, () => {}),
  };
}

/** The figure itself flips, as a group's does on the groups list. */
function BalanceFigure({ net, currency }: { net: number; currency: CurrencyCode }) {
  const { can, copied, copy: write } = useCopyFigure(net, currency);
  const shown = money(net, currency, net !== 0);
  const className = `bignum balfig ${signClass(net)}`;
  if (!can) return <div className={className} style={{ fontSize: "var(--fs-body)" }}>{shown}</div>;
  return (
    <button type="button" className={`${className} flipfig${copied ? " copied" : ""}`} style={{ fontSize: "var(--fs-body)" }}
      onClick={write}>
      <span className="amtface">{shown}</span>
      {/* Always drawn: the flip back is a transition on a class going away. */}
      <span className="copiedface" aria-hidden={!copied}>
        <Icon name="check" size={16} />
        <span className="sm">{copy.groups.copied}</span>
      </span>
    </button>
  );
}

/** The payment's figure in its card: one figure, so the glyph beside it flips instead. */
function PaymentFigure({ minor, currency }: { minor: number; currency: CurrencyCode }) {
  const { can, copied, copy: write } = useCopyFigure(minor, currency);
  const shown = money(minor, currency);
  if (!can) return <div className="bignum settleamt">{shown}</div>;
  return (
    <button type="button" className="bignum settleamt copyamt" onClick={write}>
      {shown}
      <FlipCheck name="copy" size={16} on={copied} />
    </button>
  );
}

/**
 * What a suggested payment opens: the row again, enlarged, and two buttons.
 * Nothing is editable — two names, an arrow and a figure are all Record
 * writes, and the only question is whether it happened. A different payment
 * is an ordinary entry, or an edit afterwards.
 */
function SettleDialog({ t, groupId, actor, base, payIn, nameOf, paymentInfo, onClose }: {
  t: Transfer;
  groupId: string; actor: string; base: string;
  payIn: PayIn | undefined;
  nameOf: (id: string) => string;
  /** The recipient's own words on how to pay them: selectable, since it may hold several ways and a note. */
  paymentInfo: string | undefined;
  onClose: () => void;
}) {
  const from = nameOf(t.from);
  const to = nameOf(t.to);
  const currency = payIn?.code ?? base;
  const amountMinor = payIn ? amountWorth(t.amountMinor, base, payIn.code, payIn.rate) : t.amountMinor;
  return (
    <ConfirmDialog title={copy.group.recordTitle} confirm={copy.act.record}
      onConfirm={async () => {
        await recordSettlement(groupId, actor, {
          fromMember: t.from,
          toMember: t.to,
          amountMinor,
          currency,
          // In the group's own currency there is no rate; in another, the one the
          // figures on screen were worked out at.
          rateToBase: payIn?.rate ?? "1",
          rateSource: payIn?.source ?? null,
          occurredAt: Date.now(),
          note: copy.form.reimbursement,
        });
        onClose();
      }}
      onClose={onClose}>
      <div className="settle">
        <div className="settleflow">
          <span className="settlename">{from}</span>
          <Icon name="arrow" size={18} className="settlearrow" />
          <span className="settlename">{to}</span>
        </div>
        <PaymentFigure minor={amountMinor} currency={currency} />
        {paymentInfo ? (
          <div className="settlepay">
            <div className="settlepaylabel">{copy.group.paymentInfo.whose(to)}</div>
            <p className="selectable quicktext">{paymentInfo}</p>
          </div>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}

/**
 * Free text, as the person wants to be paid: an IBAN, a handle, a line on which
 * they prefer. Emptied, it is removed.
 */
function PaymentInfoDialog({ groupId, me, initial, onClose }: {
  groupId: string; me: string; initial: string; onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const title = copy.group.paymentInfo.title;
  async function save() {
    if (busy) return;
    if (value.trim() === initial.trim()) { onClose(); return; }
    setBusy(true);
    try { await setPaymentInfo(groupId, me, value); onClose(); } finally { setBusy(false); }
  }
  return (
    <Dialog title={title} onClose={onClose}>
      {/* A form, so the confirm key is the textarea's own newline (walkFields) */}
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <textarea className="dtext" data-autofocus="" data-field="payment-info-text" rows={6} maxLength={500}
          value={value} placeholder={copy.group.paymentInfo.placeholder} aria-label={title}
          autoComplete={NO_AUTOFILL} onChange={(e) => setValue(e.target.value)} />
        <div className="drow">
          <button type="button" className="btn btn-s" onClick={onClose} disabled={busy}>{copy.act.cancel}</button>
          <button type="submit" className="btn btn-p" disabled={busy}>
            {busy ? <span className="spinner" /> : null}{copy.act.save}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
