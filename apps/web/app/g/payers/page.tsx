"use client";
// Doc: docs/entry.md

import { useRouter, useSearchParams } from "next/navigation";
import { goBack } from "@/lib/nav";
import { useEffect, useRef, useState } from "react";
import { settlePayers, validatePayers } from "@bida/core";
import { MinorAmountInput } from "@/components/amount-input";
import { BadLink, Blank, Body, QueryBoundary, Screen, Scroll, TopBar } from "@/components/chrome";
import { ConfirmDialog } from "@/components/dialog";
import { RowMark } from "@/components/icons";
import { You } from "@/components/bits";
import { copy } from "@/lib/copy";
import { bare, money, payerProblemText } from "@/lib/format";
import { route } from "@/lib/group-link";
import { useClaimGate, useGroupData } from "@/lib/hooks";
import { draftAmountMinor, getDraft, saveDraft, useDraft, type EntryDraft } from "@/lib/draft";
import { collapsed, payerRows, rowOf, rowsToDraft, tapPayer, typePayer, type PayerRows } from "@/lib/payer-rows";
import { useRefusal } from "@/lib/refusal";

/**
 * Who put the money in: the split editor's "as amounts" with no other modes —
 * nobody pays "30% of the bill" — and at most one person on the rest, the
 * payer the screen opened with until somebody types. Amounts are in the
 * expense's own currency (ADR-0010).
 */
export default function PayersPage() {
  return <QueryBoundary><PayersScreen /></QueryBoundary>;
}

function PayersScreen() {
  const router = useRouter();
  const params = useSearchParams();
  const groupId = params.get("id") ?? undefined;
  const data = useGroupData(groupId);
  const unclaimed = useClaimGate(groupId, data);
  const draft = useDraft(groupId);
  const [asking, setAsking] = useState(false);
  // Done is never disabled: a press that can't go through flashes the verdict
  // line, as Save flashes the form's. A fix mid-flash takes the red class off
  // before `animationend` can fire, so the flash is ended by hand.
  const refusal = useRefusal();
  const addsUp = useRef(true);
  useEffect(() => { if (refusal.live && addsUp.current) refusal.onFlashEnd(); });
  // What the payer side looked like when this screen opened, so leaving can
  // put it back. Only the payer side: the rest of the draft isn't this
  // screen's to throw away.
  const opened = useRef<Pick<EntryDraft, "payers" | "payersRest" | "paidBy"> | null>(null);
  if (draft && !opened.current) {
    opened.current = { payers: draft.payers, payersRest: draft.payersRest, paidBy: draft.paidBy };
  }

  // No draft (a reload, a bookmark, a forward press onto a saved entry): the
  // draft lives in memory (lib/draft.ts), so there is nothing to show. Without
  // this the screen is blank forever. The grid and app/quick/result do the same.
  useEffect(() => {
    if (groupId && !data.loading && data.group && !unclaimed && !draft) {
      router.replace(route.group(groupId));
    }
  }, [groupId, data.loading, data.group, unclaimed, draft, router]);

  if (!groupId) return <BadLink />;
  if (!data.loading && !data.group) return <BadLink />;
  if (unclaimed || !data.group || !draft) {
    return <Blank title={copy.payers.title.expense} back={route.group(groupId)} />;
  }
  const gid = groupId, current = draft;
  // Which way the entry runs is which way this screen speaks: money going out
  // is paid, money coming in is received. A transfer never reaches this screen.
  const voice = draft.kind === "income" ? "income" : "expense";
  const currency = draft.currency;

  // What the form says this entry is worth, from the same function the form
  // asks: a scanned bill is worth what its lines add up to, so reading
  // `amountText` alone calls that expense €0.00.
  const amountMinor = draftAmountMinor(draft);

  const rows = payerRows(draft);
  const figures = settlePayers(amountMinor, rows.typed, rows.rest);
  const check = validatePayers(amountMinor, figures);
  addsUp.current = check.ok;

  // Both build on the draft as it now stands: two quick taps can land inside
  // one render.
  function keep(latest: EntryDraft, next: PayerRows) {
    saveDraft(gid, { ...latest, ...rowsToDraft(next, draftAmountMinor(latest), latest.paidBy) });
  }

  function setAmount(memberId: string, minor: number) {
    const latest = getDraft(gid) ?? current;
    keep(latest, typePayer(payerRows(latest), memberId, minor));
  }

  function tapRow(memberId: string, fieldId: string) {
    const latest = getDraft(gid) ?? current;
    const next = tapPayer(payerRows(latest), memberId);
    if (next === "edit") { document.querySelector<HTMLInputElement>(`[data-field="${fieldId}"]`)?.focus(); return; }
    keep(latest, next);
  }

  function done() {
    if (!check.ok) { refusal.refuse(); return; }
    const latest = getDraft(gid) ?? current;
    saveDraft(gid, { ...latest, ...collapsed(latest, draftAmountMinor(latest)) });
    goBack(() => router.back(), (to) => router.replace(to));
  }

  /** Leaving throws this screen's edits away, so ask first — as the form does. */
  function mayLeave() {
    const was = opened.current;
    const changed = was !== null && (JSON.stringify(was.payers) !== JSON.stringify(current.payers)
      || was.payersRest !== current.payersRest || was.paidBy !== current.paidBy);
    if (changed) { setAsking(true); return false; }
    return true;
  }

  function discard() {
    const was = opened.current;
    if (was) saveDraft(gid, { ...(getDraft(gid) ?? current), ...was });
    goBack(() => router.back(), (to) => router.replace(to));
  }

  return (
    <Screen>
      <Body>
        <TopBar title={copy.payers.title[voice]}
          sub={money(amountMinor, currency)} back={{ ask: mayLeave }} />

        <Scroll>
          <div className="rows">
            {data.members.map((m, i) => {
              const row = rowOf(rows, m.id);
              const on = row !== "out";
              const fieldId = `payer-${m.id}`;
              // An empty row under somebody else's rest only opens its field.
              const opens = row === "out" && rows.rest !== null;
              const label = opens ? copy.payers.edit : row === "typed" ? copy.payers.clear
                : row === "rest" ? copy.payers.takeOut : copy.payers.giveRest;
              const meta = row === "typed" ? copy.split.fixedAmount
                : row === "rest" ? copy.payers.theRest[voice] : copy.payers.out[voice];
              // A column of figures is what a confirm key is for: it walks to
              // the next person rather than closing the keyboard between each
              // one. The last row has nowhere to go, and says so.
              const last = i === data.members.length - 1;
              return (
                <div key={m.id} className={`row${on ? " inrow" : ""}${row === "rest" ? " rest" : ""}`}>
                  <button type="button" onClick={() => tapRow(m.id, fieldId)}
                    aria-label={label(m.name)}
                    style={{ display: "flex", gap: 12, alignItems: "center", flex: 1, minWidth: 0 }}>
                    {/* The dimming rides on the name, so the mark stays legible. */}
                    <span className="rmain" style={{ opacity: on ? 1 : .45 }}>
                      <span className="rtitle" style={{ display: "block" }}>
                        {m.name}{m.id === data.me ? <You /> : null}
                      </span>
                      <span className="rmeta" style={{ display: "block" }}>{meta}</span>
                    </span>
                    <RowMark row={opens ? null : row} />
                  </button>

                  <span style={{ display: "flex", alignItems: "center" }}>
                    <MinorAmountInput data-field={fieldId} className="bignum splitin"
                      enterKeyHint={last ? "done" : "next"}
                      aria-label={copy.payers.contribution[voice](m.name)}
                      currency={currency}
                      valueMinor={row === "typed" ? rows.typed[m.id] ?? 0 : 0}
                      placeholder={bare(row === "rest" ? figures[m.id] ?? 0 : 0, currency)}
                      onChangeMinor={(minor) => setAmount(m.id, minor)} />
                  </span>
                </div>
              );
            })}
          </div>
        </Scroll>
        {/* The verdict and the way out travel together, docked as on "Which
            one are you?" (`.whodock`): right below the rows on a short list, at
            the foot of the screen with the names scrolling above on a long one. */}
        <div className="pad whodock">
          {/* Payers that add up say nothing: the rows already do. */}
          {check.ok ? null : (
            <div className={`splitfoot alone bad${refusal.flash}`} style={{ marginBottom: 10 }}
              onAnimationEnd={refusal.onFlashEnd}>
              <span>{payerProblemText(check, currency, voice)}</span>
            </div>
          )}
          <button type="button" className="btn btn-p btn-lg" disabled={refusal.live}
            onClick={done}>
            {copy.act.done}
          </button>
        </div>
      </Body>

      {asking ? (
        <ConfirmDialog title={copy.payers.discardTitle} confirm={copy.act.discard}
          danger={true} onConfirm={discard} onClose={() => setAsking(false)}>
          <p>{copy.payers.discardBody}</p>
        </ConfirmDialog>
      ) : null}
    </Screen>
  );
}
