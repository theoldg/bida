"use client";
// Doc: docs/history.md

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Fragment, useMemo, useRef, useState } from "react";
import { activityFeed, entityHistory, type Revision } from "@bida/core";
import { BadLink, Blank, Body, Empty, QueryBoundary, Screen, Scroll, TopBar } from "@/components/chrome";
import { Icon } from "@/components/icons";
import { RevisionEntry, type RevisionContext } from "@/components/revision";
import { useLive } from "@/lib/db/live";
import { useCatchUp } from "@/lib/catch-up";
import { copy } from "@/lib/copy";
import { plural } from "@/lib/format";
import { parseEntrySource, route } from "@/lib/group-link";
import { historyOps, useClaimGate, useGroupData } from "@/lib/hooks";
import { useScrollPosition } from "@/lib/ledger-position";

/** How much of a long feed is drawn at a time: each tap brings the next page,
 *  never the rest at once, which in a 10,000-entry group is a freeze. */
const PAGE = 200;

/**
 * By the log read, not per visit: an unchanged log is handed back as the same
 * object (lib/db/live.ts), and a 10,000-entry group's feed cost a slow phone
 * half a second to work out again on every visit.
 */
const feeds = new WeakMap<object, Revision[]>();

/** How many pages each feed had open, so a way back can reach the row it left. */
const pagesShown = new Map<string, number>();

function feedOf(ops: Parameters<typeof activityFeed>[0]): Revision[] {
  let feed = feeds.get(ops);
  if (!feed) feeds.set(ops, feed = activityFeed(ops));
  return feed;
}

export default function HistoryPage() {
  return <QueryBoundary><HistoryScreen /></QueryBoundary>;
}

function HistoryScreen() {
  const params = useSearchParams();
  const groupId = params.get("id") ?? undefined;
  const entryId = params.get("e") ?? undefined;
  // An entry's own history is below the entry, so it carries the entry's own
  // `via` back up with it (lib/group-link.ts).
  const via = parseEntrySource(params.get("via"));
  const data = useGroupData(groupId);
  const unclaimed = useClaimGate(groupId, data);
  const address = groupId ? route.history(groupId, entryId, via) : "";
  const [shown, setShownState] = useState(() => pagesShown.get(address) ?? PAGE);
  const setShown = (next: (n: number) => number) => setShownState((n) => {
    const now = next(n);
    pagesShown.set(address, now);
    return now;
  });
  const scroll = useRef<HTMLDivElement>(null);

  // Removed members and deleted entries included: a deleted entry is half the
  // reason to open history, and a member who left is still in their own past.
  const { memberById, expenseById, settlementById } = data;

  const loaded = useLive("historyOps", historyOps(groupId), [groupId]);
  // The group's feed is where what's new gets seen; one entry's history isn't.
  const fresh = useCatchUp(entryId ? undefined : groupId, loaded) ?? new Set<string>();

  // One id, both tables (ADR-0010). **Looked up in the maps that keep the
  // deleted ones** — the alive-only lists would title every deleted entry
  // "Transfer", the fallback branch.
  const subject = entryId
    ? expenseById.get(entryId) ?? settlementById.get(entryId)
    : undefined;
  // An entry's history backs up to the entry, deleted or not: a deleted one's
  // screen is where Restore is.
  const back = !groupId ? "/" : entryId ? route.entry(groupId, entryId, via) : route.group(groupId);
  const subjectName = !subject ? undefined
    : "description" in subject
      ? (subject.description?.trim() || copy.history.untitled) : copy.group.transfer;
  // **Rendering is paged, never the list**: slicing it would make the count
  // report the slice size as the group's revision total.
  const feed = useMemo(() => !groupId || !loaded ? [] : entryId ? entityHistory(loaded, entryId) : feedOf(loaded),
    [groupId, entryId, loaded]);
  // **What the ledger's dot meant goes above a jagged line**, the rest under
  // it. Pulled up rather than marked in place: a phone that was offline lands
  // changes stamped days back, and above the line has to mean exactly new.
  const isNew = (r: Revision) => fresh.has(r.op.id);
  const revisions = fresh.size === 0 ? feed : [...feed.filter(isNew), ...feed.filter((r) => !isNew(r))];
  const visible = revisions.slice(0, shown);
  const rest = revisions.length - visible.length;

  // Comes back where it was left, on a way back only — as the ledger does.
  useScrollPosition(scroll, address, "rev",
    !!groupId && !data.loading && !unclaimed && loaded !== undefined && !!data.group);

  if (!groupId) return <BadLink />;
  // Until the log answers, its count would read "0 revisions".
  if (data.loading || unclaimed || loaded === undefined) {
    return <Blank back={back} />;
  }
  if (!data.group) return <BadLink />;
  const group = data.group;
  const currency = group.baseCurrency;

  const context: RevisionContext = {
    groupId: group.id, currency, memberById, expenseById, settlementById, via: "history",
    source: group.importedFrom,
  };

  return (
    <Screen>
      <Body>
        <TopBar
          title={entryId ? copy.history.entryTitle : copy.history.title}
          sub={copy.history.subject(
            entryId ? subjectName ?? copy.history.entry : group.name,
            plural(revisions.length, copy.noun.revision))}
          back={back}
        />

        <Scroll ref={scroll}>
          <div className="pad">
            {revisions.length === 0 ? (
              <Empty title={copy.history.empty} />
            ) : (
              <div className="tl">
                {visible.map((rev, i) => (
                  <Fragment key={rev.op.id}>
                    <RevisionEntry rev={rev} first={i === 0} context={context} linked={!entryId} />
                    {i === fresh.size - 1 && i < revisions.length - 1 ? <Torn /> : null}
                  </Fragment>
                ))}
              </div>
            )}

            {rest > 0 ? (
              <button className="btn btn-s" style={{ marginTop: 12 }}
                onClick={() => setShown((n) => n + PAGE)}>
                {copy.history.more(String(Math.min(rest, PAGE)))}
              </button>
            ) : null}

            {/* A step out, not an action: a link at the foot of the timeline
                rather than a button in a bar. */}
            {entryId ? (
              <Link href={route.history(groupId)} className="tlink entrygroup">
                <Icon name="clock" size={13} />
                <span>{copy.group.groupHistory}</span>
                <Icon name="chev" size={13} />
              </Link>
            ) : null}
          </div>
        </Scroll>
      </Body>
    </Screen>
  );
}

/** Where what's new ends: a torn edge, labelled, across the rail. */
function Torn() {
  return (
    <div className="torn" role="separator" aria-label={copy.history.newLine}>
      <span>{copy.history.newLine}</span>
    </div>
  );
}
