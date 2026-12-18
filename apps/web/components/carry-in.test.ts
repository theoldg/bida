import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../lib/db/dexie";
import { getDevice, updateDevice } from "../lib/db/device";
import { keepCarried } from "../lib/install";
import { restoreCarried } from "./carry-in";

vi.mock("../lib/db/sync", () => ({ syncGroup: vi.fn(() => Promise.resolve()) }));

/**
 * Chrome can clear an origin's IndexedDB, caches and worker and leave its
 * localStorage (docs/pwa.md#a-wiped-database-comes-back): the carry is what the
 * groups come back from.
 */
describe("a database that came back empty", () => {
  beforeEach(async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    const d = db();
    await Promise.all([d.device.clear(), d.groupKeys.clear(), d.ops.clear(), d.identities.clear()]);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("gets every carried key back, and who this phone was in each", async () => {
    keepCarried([{ groupId: "g1", secret: "s1", me: "ana" }, { groupId: "g2", secret: "s2" }]);
    await restoreCarried();
    const keys = await db().groupKeys.toArray();
    expect(keys.map((k) => [k.groupId, k.secret]).sort()).toEqual([["g1", "s1"], ["g2", "s2"]]);
    expect((await getDevice()).meByGroup).toEqual({ g1: "ana" });
  });

  it("touches nothing while any key is held", async () => {
    await db().groupKeys.put({ groupId: "g9", secret: "s9", lastSeq: 0 });
    keepCarried([{ groupId: "g1", secret: "s1" }]);
    await restoreCarried();
    expect((await db().groupKeys.toArray()).map((k) => k.groupId)).toEqual(["g9"]);
  });

  it("brings back no group this device left or saw deleted", async () => {
    await updateDevice({ leftGroups: ["g1"], deletedGroups: ["g2"] });
    keepCarried([{ groupId: "g1", secret: "s1" }, { groupId: "g2", secret: "s2" }, { groupId: "g3", secret: "s3" }]);
    await restoreCarried();
    expect((await db().groupKeys.toArray()).map((k) => k.groupId)).toEqual(["g3"]);
  });

  it("does nothing with no carry", async () => {
    await restoreCarried();
    expect(await db().groupKeys.count()).toBe(0);
  });
});
